"""MCP 服务器：给支持 MCP 的 AI 用的工具层。"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import urllib.parse
from pathlib import Path

from .assistant import (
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
from .capabilities import cmd_lan_status, discover
from .core import FILTERS, TYPES, VERSION, Client, CliError, card_summary, find_paper, paper_detail
from .fast_intake import cmd_fast_intake
from .figures_batch import cmd_figures_apply, cmd_figures_export
from .folders import SORT_MODES
from .ingest import (
    card_detail,
    card_detail_from_detail,
    cmd_approve,
    cmd_batch_fix,
    cmd_cards,
    cmd_figure_layout,
    cmd_figures,
    cmd_fix,
    cmd_layout_check,
    cmd_papers,
    cmd_publish,
    cmd_reread,
    cmd_unapprove,
    cmd_upload,
    paper_summary,
    wait_for,
)
from .library import (
    cmd_annotate,
    cmd_annotations,
    cmd_clear_ai_answers,
    cmd_dedup,
    cmd_detail,
    cmd_drafts,
    cmd_export,
    cmd_library,
    cmd_library_trash,
    cmd_links,
    cmd_locate,
    cmd_onenote,
    cmd_purge,
    cmd_regroup,
    cmd_relation,
    cmd_restore,
    cmd_stats,
    cmd_tags,
    cmd_usage,
    cmd_variants,
    cmd_withdraw,
    edit_library,
    resolve_publication_id,
)
from .scanning import cmd_blocks, cmd_confirm_structure, cmd_layout, cmd_pages, cmd_read_cuts
from .startup import CHECKERS, PLANS, READERS, SKILL_TOPICS, cmd_config, cmd_skill, cmd_start, cmd_status
from .ui import ui_get, ui_post

# ---------------------------------------------------------------- MCP（给支持 MCP 的 AI 用）

MCP_PROFILES = ("core", "full")
MCP_CORE_TOOL_NAMES = frozenset(
    {
        "capabilities",
        "lan_status",
        "skill_guide",
        "status",
        "fast_intake_paper",
        "upload_paper",
        "wait_paper",
        "list_papers",
        "get_paper_pages",
        "get_paper_blocks",
        "cut_questions",
        "list_cards",
        "show_card",
        "fix_card",
        "batch_fix_cards",
        "set_figures",
        "export_question_figures",
        "apply_question_figures",
        "approve_cards",
        "publish_paper",
        "locate_question",
        "search_library",
        "manage_folder",
        "read_workbench",
        "decide_workbench_proposal",
        "decide_workbench_batch",
        "edit_library_question",
        "list_library_trash",
        "withdraw_library_question",
        "restore_library_question",
        "purge_library_question",
        "stage_figure_restoration",
        "material_handoff",
        "propose_question_change",
        "read_onenote_note",
        "list_drafts",
        "get_draft",
        "save_draft",
        "export_paper",
    }
)


def resolve_mcp_profile(profile: str | None = None) -> str:
    raw = profile if profile is not None else os.environ.get("TIYOUJU_MCP_PROFILE")
    normalized = (raw or "core").strip().lower()
    if normalized not in MCP_PROFILES:
        raise CliError(f"不支持的 MCP profile：{raw}（可选 core 或 full）")
    return normalized


def mcp_tools_for_profile(profile: str | None = None) -> list[tuple[str, str, dict]]:
    resolved = resolve_mcp_profile(profile)
    if resolved == "full":
        return list(MCP_TOOLS)
    return [tool for tool in MCP_TOOLS if tool[0] in MCP_CORE_TOOL_NAMES]


CORE_INSTRUCTIONS = (
    "题有据。优先帮用户省软件里的付费 API 额度："
    "① 常规小卷（≤8 页）且你自身支持看图时，默认优先由你亲自看图直录（用当前助手自带/免费额度，不消耗软件看图 API）："
    "upload_paper(parse_mode='manual'；若软件配了免费 MinerU 且获云授权可传 parse_mode='mineru', scan_only=true, allow_cloud=true 只扫高精度框) "
    "→ get_paper_pages(grid=true) 看原页图 → cut_questions(带 stem/options/regions/figures, snap_blocks=true) 一次落库；"
    "② 大卷（>8 页，防撑爆对话上下文）、当前客户端不能看图、或用户明确要求交给软件后台跑时，改用 fast_intake_paper(paths=[...], allow_cloud=true) 整页直出。"
    "按需用 capabilities 查询当前工具和版本。读题用 locate_question，批改用 read_onenote_note，录题前先读 intake/fast。"
    "先按学生原思路核对，只有明确要求时给完整解法。云端上传、写回、发布或开启共享按用户明确授权执行。"
    "不要索取密钥或配对码。助手拥有完整题库权限：可直接改已入库题（edit_library_question）、处理待处理提案（read_workbench/decide_workbench_proposal/decide_workbench_batch）、审核入库、撤回/恢复/永久删除；写操作如实记录操作者与 AI 来源，不冒充人工，永久删除前确认目标并显式 confirm=true。现行 Eagle 界面没有独立「助手工作台」入口，提案用 MCP 工具处理。"
)


MCP_INSTRUCTIONS = (
    "遇到版本差异先用 capabilities 按当前档位查找可用工具。lan_status 只读检查局域网，不能代开共享。\n"
    "录卷先静默调用 status，默认优先帮用户省软件里配的看图 API 额度（绝不擅自先烧用户软件 API Key）：\n"
    "【第 1 顺位（默认首选 · 常规 ≤8 页试卷 & 复杂教辅 & 0 软件密钥）：由你（当前助手）亲自看图直录】"
    "充分利用当前助手（如豆包 / WorkBuddy）自带或每日赠送的看图额度，软件看图 API 费用为 0："
    "先 upload_paper(paths=[...], parse_mode='manual')（纯本机零云上传；若 status 显示已配 MinerU 且获云授权，可传 parse_mode='mineru', scan_only=true, allow_cloud=true 只借 MinerU 免费额度扫高精度块）"
    " → wait_paper → get_paper_pages(paper, pages='0-3', grid=true) 查看带 0–1000 网格的高清原页图（可选 get_paper_blocks 看版面块）"
    " → 你自己看完图直接调用 cut_questions(questions=[...], snap_blocks=true) 批量直录 stem/options/question_type/regions/figures；"
    "传入 stem 直接落库为 text_source=assistant 待核对黄卡（跳过内置 OCR 队列），原卷有 MinerU/本地版面块时 snap_blocks=true 会纯本机把粗框与配图吸附到高精度块上。"
    "局部微调用 edit_question_layout；后续核对/清图/入库均走 show_card / batch_fix_cards / set_figures / approve_cards。\n"
    "【第 2 顺位（大卷 >8 页 / 当前客户端不能看图 / 用户明确要求软件后台跑）：软件内置看图模型整页直出】"
    "大卷塞进对话会撑爆上下文，或纯文本客户端无法看图时，先 skill_guide(topic='fast')，再调用 fast_intake_paper(paths=[...], allow_cloud=true)"
    "（须先得到使用者明确云授权；已有 scan-only 试卷可传 paper 续跑/等待）。它调用软件「API 配置」里的看图模型，2 并发滑动窗口一次完成上传、块引导整页单遍直出、"
    "规则后处理和黄卡局部放大重读，返回待核对题卡、疑点列表和调用统计；只生成待核对题卡，绝不自动通过或入库。之后用 list_cards(filter=todo) / show_card(cards=[...]) "
    "对照原卷核对，batch_fix_cards 一次改字，set_figures 处理配图，核对后可用 approve_cards / publish_paper 审核入库（如实记录 AI 来源，不冒充人工）。\n"
    "旧版没有 fast_intake_paper 时再走下面的上传与一屏流水线：整卷快录先 skill_guide(topic='fast')，然后 "
    "upload_paper(paths=[...], allow_cloud=true) → wait_paper → list_cards + get_paper_pages(grid=true) 同一轮看完 → "
    "batch_fix_cards 一次改完文字 → show_card(cards=[...]) 一次导出多题裁片与配图 → "
    "set_figures(cards=[...], none=true) 一次确认多题无图、set_figures(replace_figure={'1': A, ...}) 一次换多张清稿图 → "
    "approve_cards(green=true) → publish_paper → update_paper_folder 改名。客户端 HTTP 500/502/503/504 会自动等 1s/2s 重试 2 次，不必自己写 sleep 循环。\n"
    "题有据：把扫描/拍照的数学试卷变成核对过的题库。支持两条录题路线：\n"
    '1) 普通试卷先判断资料类型（upload 的 material_type=auto 按页数区分试卷/教材，structure 的 page_ranges/signals 看题号是否连续；题号重启进 needs_grouping，讲义/知识点总结会被 classify_numbering 拒绝），是普通试卷就直接按题号一次切完、不要逐题划框：upload_paper(parse_mode="mineru", cut_only=true, allow_cloud=true，需用户明确云授权；MinerU 切题模式不需要看图读题密钥) → wait_paper → '
    "list_cards(filter=todo) 分流（跨页 cross_page/双栏/漏切 flags/配图 figure_status/试卷级 paper.notes）→ 只修有问题的题（edit_question_layout / cut_questions replace_scope / set_figures）→ "
    "有配图需要排版时用 set_figures（支持 widths/modes/aligns/anchors/rows/numbers 及批量 items）→ get_figure_layout 读回 → check_layout 自检并按 suggestion 回调 → "
    "普通试卷直接把全部题转可编辑文字、不要中途问使用者：read_cut_questions(paper, wait=true) → 再用 list_cards(summary=true) 看 source_image_mode=0 确认后台识读全部完成（--wait 可能提前返回 ready），随后逐题对照原卷核对（助手有权限直接改字、审核、入库，如实记录 AI 来源）；助手在异常信号（needs_grouping / 漏切 / 题数异常 / 配图疑点 / 使用者点名）时重点复核。\n"
    "遇 needs_grouping（题号重启/疑似合订卷）先看 structure.suggested_scopes，确认是同一份资料 confirm_paper_structure，确实是多份交用户拆分。\n"
    "2) 助手自主探查与切题（复杂教辅/内置切题不适用/自动切不对时，也是未配置看图密钥时的路线）：upload_paper(scan_only=true 或 manual) → wait_paper → "
    "get_paper_blocks（读 MinerU/本地文字块及 bbox）与 get_paper_pages(grid=true，查看原页高清图与 0–1000 网格）→ "
    "由你自己分析章节与题号规则后调用 cut_questions 批量切题；cut_questions 支持双轨：传入 stem 直接落库为 text（跳过内置 OCR 队列），"
    "或不传 stem 只存切图范围（body_mode=source_image），之后可按需调用 read_cut_questions 交给内置看图模型识读；局部微调用 edit_question_layout。\n"
    "你打的勾记成“AI 通过”，使用者会再核对。不要碰密钥；缺密钥请使用者在软件“设置 → 常用”里填写"
    "（status 会给出申请网址，费用与额度按当前账户规则）。题卡写着“MinerU 初稿”或助手直录时（AI 助手读题），"
    "题面还没人看图核对过：每一道都要对照截图逐字核对。"
    "题型没读出来（type_blocked）的题不能通过：先用 fix_card 只传 type 选好题型。"
    "用户明确需要标签或参考答案时，当前助手自己完成，不需要豆包API：configure_features明确打开所需开关，"
    "list_enrichment_tasks → prepare_enrichment（看题面、原卷和配图，按目录选标签或自己解题复核）→ submit_enrichment。"
    "按每个kind任务的fingerprint提交，不改原卷答案或审核；结果仍是AI附加内容、未核对。独立模型API只是可选方式。"
    "用户要整批生成时，逐个入库题prepare，再按每个kind分别submit，不把多道题合成一段答案。"
    "用户明确要以后新题入库时自动处理，可configure_enrichment_auto设置自动排队（默认关闭），所需feature仍需显式启用。"
    "自动任务在新题入库之后创建；助手模式由当前助手继续领取完成，不声称已在OCR前生成答案或已常驻豆包。"
    "已经入库的题可直接用 edit_library_question 改题面/选项/题型/正文模式/配图/原卷范围/答案解析并直接生成新版本生效（如实记录 AI 来源）；也可选用 propose_question_change 交提案后用 decide_workbench_proposal / decide_workbench_batch 采纳并直接发布生效。"
    "read_workbench(include_images=true) 可在读待处理提案时把题目原图/配图作为图片内容块附回（默认附带最多 12 张，可用 max_images 调整）。"
    "撤回入库/查看回收站/恢复/永久删除用 withdraw_library_question / list_library_trash / restore_library_question / purge_library_question（永久删除必须 confirm=true，不可恢复）。"
    "严禁用 propose_question_change 批量灌整本答案书：批量写入标准答案书/官方解析必须使用 import_solutions（直接写入版本化解析层、不打回黄卡、默认保护已有解析且支持 undo_solutions 整批撤销）。"
    "但整理文件夹（list_folders / manage_folder / apply_folder_tree / set_question_sections / update_paper_folder / manage_tag_groups）直接生效并支持撤销。"
    "批量干活先 claim_work 领一批（每道活带到期时间，助手没了活会自己回到池子里），干不完 release_work 交回。"
    "where_is_the_teacher 告诉你老师此刻在哪、你刚提的有没有被否决。"
    "要看软件界面（例如“这个按钮怎么灰了”“点了保存没反应”）用 look_at_screen：返回文字界面树，不是截图；"
    "ref 只对当前快照有效。界面工具只用于调试；要改题、处理提案、审核入库、撤回/恢复/删除，用 edit_library_question / decide_workbench_* / withdraw_library_question 等接口。现行 Eagle 界面没有独立「助手工作台」入口。\n"
    "共研题目、统计分析与智慧组卷：library_stats 统计全景；locate_question / get_question_detail 按 Q-xxxxxxxx 秒查单题完整详情与原卷截图；search_library 支持翻页、排序、排除近期已用题及缺答案解析筛选；"
    "list_tags 只读查看标签目录；scan_duplicates 只读扫描重题簇（不自动合并），bind_variants / unbind_variant 管理变式题组；"
    "list_onenote_notes / read_onenote_note / open_onenote_note / create_onenote_note 完整串联 OneNote 笔记读写与跳转；"
    "list_exam_usage 查看用题防撞车记录，list_drafts / get_draft / save_draft 自动保存组卷草稿，export_paper 把草稿或指定题目导出成 PDF / Word 文件（服务端自动排版公式，支持 pdf/docx/split），create_backup 打包备份。"
)


def _schema(properties: dict, required: list[str] | None = None) -> dict:
    return {"type": "object", "properties": properties, "required": required or [], "additionalProperties": False}


PAPER = {"type": "string", "description": "试卷：编号（前 8 位即可）、latest（最新一份）或名字里的一段"}
CARD = {"type": "string", "description": '题号，例如 "9"；题号重复时用 "#题卡编号"'}

MCP_TOOLS = [
    (
        "skill_guide",
        "按主题读安装版操作指南。start 导航，fast 快速录卷（整卷一屏流水线），connect 版本与局域网，intake 录题，question 逐题工作流，figures 配图清稿，library 题库，onenote-review 批改。",
        _schema({"topic": {"type": "string", "enum": list(SKILL_TOPICS)}}),
    ),
    (
        "capabilities",
        "核对主程序、插件、CLI 版本。按关键词查本档位命令和工具参数。",
        _schema({"query": {"type": "string", "maxLength": 100}}),
    ),
    ("lan_status", "只读检查局域网监听、手写白板权限和本机设置入口，不返回配对码。", _schema({})),
    ("status", "看题有据是否在运行、密钥是否填好、有多少试卷。", _schema({})),
    ("start_app", "题有据没开时把它打开。", _schema({})),
    (
        "configure_reading",
        "看或改读题方式（先征得使用者同意）。reader=assistant：没有看图密钥时由你对照原卷核对 MinerU 的初稿；"
        "或选 modelscope（免费）、minimax、siliconflow。不传参数就只看现状。",
        _schema(
            {
                "reader": {"type": "string", "enum": list(READERS)},
                "checker": {"type": "string", "enum": list(CHECKERS)},
                "minimax_plan": {"type": "string", "enum": list(PLANS)},
            }
        ),
    ),
    ("list_papers", "列出所有试卷和进度。", _schema({})),
    (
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
    ),
    (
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
    ),
    (
        "wait_paper",
        "等一份试卷读完（最多等 timeout 秒，没读完可以再调一次）。",
        _schema({"paper": PAPER, "timeout": {"type": "integer", "minimum": 5, "maximum": 600}}, ["paper"]),
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
        "set_figures",
        "处理配图与配图版式：单题传 card + (use/keep/none/replace_figure/add_figure 或直接传 widths/modes/aligns/anchors/rows/numbers/span_columns)；"
        "确认无图可传 cards 数组 + none=true 一次处理多题；"
        '整卷批量排版可不传 card 而传 items 或 from_file（支持 edit_question_layout(action="undo") 整批回滚）。',
        _schema(
            {
                "paper": PAPER,
                "card": CARD,
                "cards": {
                    "type": "array",
                    "items": CARD,
                    "minItems": 2,
                    "description": "多题一次确认无图（只能配合 none=true），与 card 二选一，如 [\"8\", \"10\", \"13\"]",
                },
                "use": {"type": "array", "items": {"type": "string"}},
                "keep": {"type": "boolean"},
                "none": {"type": "boolean"},
                "replace_figure": {
                    "type": "object",
                    "additionalProperties": {"type": "string"},
                    "description": '用本地图片（如清稿图）替换已有配图：1 起算的序号到图片路径映射，如 {"1": "C:/clean.png"}；默认保留原图注/版式，也可同次传 widths/modes/aligns/anchors/rows/numbers/span_columns/captions 一次生效，已入库题单次生成新版本',
                },
                "add_figure": {
                    "type": "object",
                    "additionalProperties": {"type": "string"},
                    "description": '把本地图片加为新配图：位置（stem 或 A–E）到图片路径映射，如 {"stem": "C:/clean.png"}；可同次传版式参数与 captions',
                },
                "captions": {
                    "type": "object",
                    "additionalProperties": {"type": "string"},
                    "description": '可选图下小字：编号到文字的映射（use 对应候选图编号；keep 对应 1 起算配图序号），传 "" 清空',
                },
                "widths": {
                    "type": "object",
                    "description": '可选配图宽度映射，如 {"1": "62mm", "2": "40%"}（越界将直接报错，不做静默截断）',
                },
                "modes": {
                    "type": "object",
                    "additionalProperties": {"type": "string"},
                    "description": '可选排法映射，如 {"1": "wrap", "2": "block", "3": "float"}',
                },
                "aligns": {
                    "type": "object",
                    "additionalProperties": {"type": "string"},
                    "description": '可选对齐/环绕侧映射，如 {"1": "right", "2": "center"}（wrap 仅支持 left/right）',
                },
                "anchors": {
                    "type": "object",
                    "additionalProperties": {"type": "string"},
                    "description": '可选题干文本锚点映射，如 {"1": "求 △AOB 的面积。"}（未命中报错并返回候选）',
                },
                "rows": {
                    "type": "object",
                    "additionalProperties": {"type": "string"},
                    "description": '可选并列同行分组映射，如 {"1": "r1", "2": "r1"}',
                },
                "numbers": {
                    "type": "object",
                    "additionalProperties": {"type": "string"},
                    "description": '可选图题编号映射，如 {"1": "图3"}',
                },
                "span_columns": {
                    "type": "object",
                    "description": '可选 A3 双栏跨栏开关映射，如 {"1": true}（仅 block 允许跨栏）',
                },
                "paper_size": {"type": "string", "enum": ["a4", "a3"], "description": "纸张规格（默认 a4）"},
                "columns": {"type": "integer", "enum": [1, 2], "description": "栏数（a4 默认 1，a3 默认 2）"},
                "seal_line": {"type": "boolean", "description": "是否含密封线"},
                "from_file": {"type": "string", "description": "整卷批量配图排版 JSON 文件路径（与 card 互斥）"},
                "items": {
                    "type": "array",
                    "items": {"type": "object"},
                    "description": "整卷批量配图排版条目数组（每项含 card 与 figures 数组或单图版式字段；与 card 互斥）",
                },
            },
            ["paper"],
        ),
    ),
    (
        "export_question_figures",
        "批量导出一个题库文件夹（或一道入库题）的原配图到本地目录，生成 manifest.json 和 原图/、清稿/；供外部 Agent 处理后用 apply_question_figures 回填。不改题库。",
        _schema(
            {
                "folder": {
                    "type": "string",
                    "description": "题库文件夹名称、ID 或 “上级文件夹/子文件夹” 路径，或 paper:<id>/book:<id>；与 question 二选一",
                },
                "question": {
                    "type": "string",
                    "description": "单道入库题：Q-xxxxxxxx、UUID 或定位文本；与 folder 二选一",
                },
                "out_dir": {
                    "type": "string",
                    "description": "导出目录的绝对路径（建议用独立工作目录，原图输出到其下 原图/，改好放 清稿/）",
                },
            },
            ["out_dir"],
        ),
    ),
    (
        "apply_question_figures",
        "把处理后的配图批量回填到题库：默认只预览不写入；apply=true 才上传替换并生成题目新版本（保留旧版本与原版式）。",
        _schema(
            {
                "manifest": {"type": "string", "description": "export_question_figures 生成的 manifest.json 路径"},
                "from_dir": {"type": "string", "description": "处理后的图片目录；省略用清单同级的 清稿/"},
                "only": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "只处理指定配图标号（如 Q-xxxxxxxx-1）或题目编号；省略处理全部",
                },
                "apply": {"type": "boolean", "description": "默认 false 只预览；true 才真正写入题库"},
            },
            ["manifest"],
        ),
    ),
    (
        "get_figure_layout",
        "只读读取一道题当前每张配图的版式元数据（index/slot/width_mm/mode/align/anchor/row_group/number/caption）及可用锚点候选。",
        _schema({"paper": PAPER, "card": CARD}, ["paper", "card"]),
    ),
    (
        "check_layout",
        "对整份试卷或指定题卡执行配图排版自检，逐图回报 wrap_downgraded、width_ratio、remaining_text_mm、page_break_risk、column_conflict 与可执行 suggestion。",
        _schema(
            {
                "paper": PAPER,
                "cards": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": '可选指定题号列表，如 ["1", "2", "3"]；不传则检查整卷',
                },
                "paper_size": {"type": "string", "enum": ["a4", "a3"], "description": "纸张规格（默认 a4）"},
                "columns": {"type": "integer", "enum": [1, 2], "description": "栏数（a4 默认 1，a3 默认 2）"},
                "seal_line": {"type": "boolean", "description": "是否按含密封线栏宽检测"},
            },
            ["paper"],
        ),
    ),
    (
        "approve_cards",
        "逐题对照原卷无误后打勾（记为 AI 通过）。cards 写题号；green=true 一起通过已核对的绿卡。",
        _schema(
            {"paper": PAPER, "cards": {"type": "array", "items": {"type": "string"}}, "green": {"type": "boolean"}},
            ["paper"],
        ),
    ),
    (
        "approve_text_direct_cards",
        "只批量通过纯文字直切题（助手切题并直接录入文字，无图、无候选图、无其他疑点）。默认只预览，apply=true 才通过并入库；记为 AI 审核，不冒充人工。",
        _schema(
            {"paper": PAPER, "apply": {"type": "boolean", "description": "false/不传只预览；true 才真正通过并入库"}},
            ["paper"],
        ),
    ),
    (
        "unapprove_card",
        "撤销自己（AI）打的勾。人工通过的不能撤。",
        _schema({"paper": PAPER, "card": CARD}, ["paper", "card"]),
    ),
    ("reread_card", "让题有据的读题模型重读一道题。", _schema({"paper": PAPER, "card": CARD}, ["paper", "card"])),
    ("publish_paper", "把已通过的题入库（AI 通过的题在题库里标着“AI 审核”）。", _schema({"paper": PAPER}, ["paper"])),
    (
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
    ),
    (
        "library_stats",
        "只读统计全库或指定试卷的题型、审核、答案、OneNote 笔记及草稿全景概览。",
        _schema({"paper": PAPER}),
    ),
    (
        "locate_question",
        "通过题目短码（如 Q-xxxxxxxx）、UUID 或整段定位文本秒查一道已入库题，并返回题干、标签与本机原卷/配图。",
        _schema({"ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或粘贴的位置文本"}}, ["ref"]),
    ),
    (
        "get_question_detail",
        "获取已入库题目的完整详情：版本历史、一题多源证据、已保存答案解析与本机原卷图。",
        _schema({"ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或粘贴的位置文本"}}, ["ref"]),
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
        "unlink_questions",
        "移除一条题目关联，默认引导子问。",
        _schema(
            {"parent_id": {"type": "string"}, "child_id": {"type": "string"}, "relation_type": {"type": "string"}},
            ["parent_id", "child_id"],
        ),
    ),
    (
        "get_question_tree",
        "查看问题脉络、上级、顺序和视频时间点。",
        _schema({"publication_id": {"type": "string"}}, ["publication_id"]),
    ),
    (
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
    ),
    (
        "undo_metadata_batch",
        "撤销一次批量清除 AI 答案或变更题组（按 batch_id 整批恢复）。",
        _schema({"batch_id": {"type": "string", "description": "批次号"}}, ["batch_id"]),
    ),
    (
        "export_question_annotations",
        "把题卡名称、备注和参考链接导出成轻量 JSON 文件，不搬整库。",
        _schema({"path": {"type": "string", "description": "导出的 JSON 文件路径"}}, ["path"]),
    ),
    (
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
    ),
    (
        "list_tags",
        "只读查看用户当前的知识点与解题方法标签目录树（含题目计数，绝不修改目录）。",
        _schema({"kind": {"type": "string", "enum": ["knowledge", "method"], "description": "筛选知识标签或方法标签"}}),
    ),
    ("scan_duplicates", "只读扫描潜在重题簇、相似变式建议与已有变式题组（不自动合并或删题）。", _schema({})),
    (
        "bind_variants",
        "将多道同类题目绑定为可互换变式题组（至少 2 道，支持短码或 UUID）。",
        _schema({"question_ids": {"type": "array", "minItems": 2, "items": {"type": "string"}}}, ["question_ids"]),
    ),
    (
        "unbind_variant",
        "将一道题从所属变式题组解绑。",
        _schema({"question_id": {"type": "string", "description": "Q-xxxxxxxx 短码或 UUID"}}, ["question_id"]),
    ),
    (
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
    ),
    (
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
    ),
    (
        "open_onenote_note",
        "唤起桌面版 OneNote 并跳到指定题目的笔记页（方便老师直接手写）。",
        _schema({"ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或定位文本"}}, ["ref"]),
    ),
    (
        "create_onenote_note",
        "为尚未关联笔记的题目在桌面版 OneNote 中新建专属答题页并双向绑定。",
        _schema({"ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或定位文本"}}, ["ref"]),
    ),
    (
        "list_exam_usage",
        "只读查看近期组卷出题使用记录，出新卷时避开近期已用题。",
        _schema({"limit": {"type": "integer", "minimum": 1, "maximum": 100}}),
    ),
    ("list_drafts", "只读列出已保存的组卷草稿。", _schema({})),
    (
        "get_draft",
        "读取指定组卷草稿的详细题目顺序与打印排版设置。",
        _schema({"draft_id": {"type": "string"}}, ["draft_id"]),
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
        "configure_features",
        "只读查看标签/参考答案开关，或按用户明确生成需求启用/关闭。默认关闭；不配置API、不生成内容。",
        _schema(
            {
                "enable": {"type": "array", "items": {"type": "string", "enum": list(ENRICH_FEATURES)}},
                "disable": {"type": "array", "items": {"type": "string", "enum": list(ENRICH_FEATURES)}},
            }
        ),
    ),
    (
        "list_enrichment_tasks",
        "查看待当前助手自己完成的标签/参考答案任务。不自动启用功能或调用云模型。ids是入库题UUID。",
        _schema(
            {
                "ids": {"type": "array", "maxItems": 500, "items": {"type": "string"}},
                "limit": {"type": "integer", "minimum": 1, "maximum": 50},
            }
        ),
    ),
    (
        "configure_enrichment_auto",
        "查看或明确设置新题入库后自动排队标签/参考答案（默认关闭）。不改功能开关、模型、API或旧题；助手继续领任务完成。",
        _schema({"tags": {"type": "boolean"}, "answer": {"type": "boolean"}}),
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
        "release_work",
        "把没干完的助手活交回池子，别的助手能接着领。",
        _schema(
            {
                "ids": {"type": "array", "minItems": 1, "maxItems": 500, "items": {"type": "string"}},
                "agent": {"type": "string", "description": "真实助手名称，缺省使用当前MCP客户端名"},
            },
            ["ids"],
        ),
    ),
    (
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
    ),
    (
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
    ),
    (
        "list_solution_batches",
        "查看最近的批量解析导入历史批次（可用于核查或整批撤销）。",
        _schema({"limit": {"type": "integer", "minimum": 1, "maximum": 50}}),
    ),
    (
        "undo_solutions",
        "整批撤销指定（或最近一次）批量解析导入；若某题后续已被人工另行修改则自动跳过保护。",
        _schema({"batch_id": {"type": "string", "description": "要撤销的批次 UUID（省略则撤销最近一次未撤销批次）"}}),
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
        "list_library_trash",
        "查看题库回收站：已下架题目与归档资料；summary=true 只返回计数。",
        _schema({"summary": {"type": "boolean"}}),
    ),
    (
        "withdraw_library_question",
        "把题目从题库撤回（移入回收站），支持多道题。",
        _schema({"refs": {"type": "array", "items": {"type": "string"}, "minItems": 1}}, ["refs"]),
    ),
    (
        "restore_library_question",
        "从回收站恢复已撤回的题目。",
        _schema({"refs": {"type": "array", "items": {"type": "string"}, "minItems": 1}}, ["refs"]),
    ),
    (
        "purge_library_question",
        "永久删除回收站里的题目及磁盘文件（不可恢复）。必须显式传 confirm=true。",
        _schema(
            {
                "refs": {"type": "array", "items": {"type": "string"}, "minItems": 1},
                "confirm": {"type": "boolean", "description": "必须为 true 才会永久删除"},
            },
            ["refs", "confirm"],
        ),
    ),
    (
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
    ),
    (
        "material_handoff",
        "读取某份资料的交接单：待审草稿题、存疑项、暂存清稿图与待核对提案一屏汇总（只读）。",
        _schema({"paper_id": {"type": "string", "description": "资料/试卷 UUID"}}, ["paper_id"]),
    ),
    ("where_is_the_teacher", "问一句老师此刻在哪、你刚提的改动有没有被否决。", _schema({})),
    (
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
    ),
    (
        "wait_for_screen_change",
        "等界面变化（最多 25 秒）。适合点完保存或等待加载后确认结果；返回变化后的文字快照。",
        _schema(
            {
                "since": {"type": "integer", "minimum": 0, "description": "上一次快照的 revision"},
                "timeout": {"type": "integer", "minimum": 1, "maximum": 25},
                "tab": {"type": "string"},
            }
        ),
    ),
    (
        "list_folders",
        "查看题库文件夹树（我的文件夹、试卷夹、教材章节树、自定义目录、资料归类、智能文件夹、排序方式与标签个人分组）。",
        _schema({}),
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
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
    ),
    (
        "get_paper_blocks",
        "获取资料已扫描的版面块（MinerU/本地文字层文本、表格Markdown、bbox坐标及suggested_scopes结构）。",
        _schema(
            {"paper": PAPER, "pages": {"type": "string", "description": '可选，只看某几页（如 "0,1" 或 "0-5"）'}},
            ["paper"],
        ),
    ),
    (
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
    ),
    (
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
    ),
    (
        "confirm_paper_structure",
        "任务因题号重启/疑似合订卷停在 needs_grouping 时：确认属于同一份资料，按建议分组继续切题；重复题号分属不同题组。"
        "确实是多份资料要拆分时不要调用，交给用户在软件里拆分。",
        _schema({"paper": PAPER}, ["paper"]),
    ),
    (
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
    ),
]


def _ns(**values) -> argparse.Namespace:
    defaults = {"json": True, "force": False, "out": None, "no_images": False}
    return argparse.Namespace(**{**defaults, **values})


def _card_image_paths(result: dict) -> list[str]:
    images = result.get("images") or {}
    paths = images.get("question_images") or [
        images.get("candidates") or images.get("crop"),
        *(images.get("figures") or []),
    ]
    return [path for path in paths if path]


def mcp_call(
    client: Client, name: str, arguments: dict, *, profile: str | None = None
) -> tuple[dict | list, list[str]]:
    """Run one tool; return (result, image paths to attach)."""
    a = arguments or {}
    if name == "skill_guide":
        topic = a.get("topic", "start")
        if not isinstance(topic, str) or topic not in SKILL_TOPICS:
            raise CliError("请选择已注册的技能主题。")
        return cmd_skill(None, _ns(topic=topic)), []
    if name == "capabilities":
        return discover(client, profile, a.get("query", "")), []
    if name == "lan_status":
        return cmd_lan_status(client, _ns()), []
    if name == "status":
        return cmd_status(client, _ns()), []
    if name == "start_app":
        return cmd_start(client, _ns(timeout=90)), []
    if name == "configure_reading":
        return cmd_config(
            client, _ns(reader=a.get("reader"), checker=a.get("checker"), minimax_plan=a.get("minimax_plan"))
        ), []
    if name == "list_papers":
        return cmd_papers(client, _ns()), []
    if name == "fast_intake_paper":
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
    if name == "upload_paper":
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
    if name == "wait_paper":
        return wait_for(
            client, find_paper(client, a.get("paper", "")), min(600, int(a.get("timeout") or 300)), quiet=True
        ), []
    if name == "list_cards":
        return cmd_cards(
            client, _ns(paper=a.get("paper", ""), filter=a.get("filter") or "all", summary=bool(a.get("summary")))
        ), []
    if name == "show_card":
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
    if name == "fix_card":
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
    if name == "batch_fix_cards":
        return cmd_batch_fix(
            client, _ns(paper=a.get("paper", ""), items=a.get("items"), file=None, force=bool(a.get("force")))
        ), []
    if name == "set_figures":

        def _kv_args(raw, label: str, *, allow_numbers: bool = False, allow_bools: bool = False) -> list[str]:
            if raw is None:
                return []
            if not isinstance(raw, dict):
                raise CliError(f"{label} 必须是编号到值的映射对象。")
            out: list[str] = []
            for k, v in raw.items():
                if not isinstance(k, (str, int)):
                    raise CliError(f"{label} 的键必须是编号。")
                if allow_bools and isinstance(v, bool):
                    out.append(f"{k}={'true' if v else 'false'}")
                elif allow_numbers and isinstance(v, (int, float)) and not isinstance(v, bool):
                    out.append(f"{k}={v}mm")
                elif isinstance(v, str):
                    out.append(f"{k}={v}")
                else:
                    raise CliError(f"{label} 的值格式不正确。")
            return out

        card_arg = a.get("card")
        if a.get("cards") is not None:
            if card_arg:
                raise CliError("card 和 cards 只传一个。")
            cards = a.get("cards")
            if not isinstance(cards, list) or not cards:
                raise CliError("cards 必须是非空的题号数组。")
            card_arg = [str(ref) for ref in cards]
        return cmd_figures(
            client,
            _ns(
                paper=a.get("paper", ""),
                card=card_arg,
                use=a.get("use") or [],
                keep=bool(a.get("keep")),
                none=bool(a.get("none")),
                replace_figure=_kv_args(a.get("replace_figure"), "replace_figure"),
                add_figure=_kv_args(a.get("add_figure"), "add_figure"),
                caption=_kv_args(a.get("captions"), "captions"),
                width=_kv_args(a.get("widths"), "widths", allow_numbers=True),
                mode=_kv_args(a.get("modes"), "modes"),
                align=_kv_args(a.get("aligns"), "aligns"),
                after=_kv_args(a.get("anchors"), "anchors"),
                row=_kv_args(a.get("rows"), "rows"),
                number=_kv_args(a.get("numbers"), "numbers"),
                span_columns=_kv_args(a.get("span_columns"), "span_columns", allow_bools=True),
                paper_size=a.get("paper_size") or "a4",
                columns=a.get("columns"),
                seal_line=bool(a.get("seal_line")),
                from_file=a.get("from_file"),
                items=a.get("items"),
            ),
        ), []
    if name == "export_question_figures":
        return cmd_figures_export(
            client, _ns(folder=a.get("folder", ""), question=a.get("question", ""), out=a.get("out_dir", ""))
        ), []
    if name == "apply_question_figures":
        return cmd_figures_apply(
            client,
            _ns(
                manifest=a.get("manifest", ""),
                from_dir=a.get("from_dir"),
                only=a.get("only") or [],
                apply=bool(a.get("apply")),
            ),
        ), []
    if name == "get_figure_layout":
        return cmd_figure_layout(client, _ns(paper=a.get("paper", ""), card=a.get("card", ""))), []
    if name == "check_layout":
        return cmd_layout_check(
            client,
            _ns(
                paper=a.get("paper", ""),
                cards=a.get("cards"),
                paper_size=a.get("paper_size") or "a4",
                columns=a.get("columns"),
                seal_line=bool(a.get("seal_line")),
            ),
        ), []
    if name == "approve_cards":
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
    if name == "approve_text_direct_cards":
        return cmd_approve(
            client, _ns(paper=a.get("paper", ""), cards=[], green=False, text_only=True, apply=bool(a.get("apply")))
        ), []
    if name == "unapprove_card":
        return cmd_unapprove(client, _ns(paper=a.get("paper", ""), card=a.get("card", ""))), []
    if name == "reread_card":
        return cmd_reread(client, _ns(paper=a.get("paper", ""), card=a.get("card", ""))), []
    if name == "publish_paper":
        return cmd_publish(client, _ns(paper=a.get("paper", ""))), []
    if name == "search_library":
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
    if name == "library_stats":
        return cmd_stats(client, _ns(paper=a.get("paper"))), []
    if name == "locate_question":
        result = cmd_locate(client, _ns(ref=[str(a.get("ref") or "")]))
        paths = [str(p) for p in (result.get("local_images") or []) if p]
        return result, paths
    if name == "get_question_detail":
        result = cmd_detail(client, _ns(ref=[str(a.get("ref") or "")]))
        paths = [str(p) for p in (result.get("local_images") or []) if p]
        return result, paths
    if name == "set_question_links":
        result = cmd_links(
            client, _ns(ref=[str(a.get("ref") or "")], link=a.get("links") or [], clear=bool(a.get("clear_links")))
        )
        return result, []
    if name == "clear_ai_answers":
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
    if name in ("link_questions", "unlink_questions", "get_question_tree"):
        action = {"link_questions": "add", "unlink_questions": "remove", "get_question_tree": "tree"}[name]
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
    if name == "regroup_questions":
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
    if name == "undo_metadata_batch":
        return (
            cmd_clear_ai_answers(
                client,
                _ns(questions=[], paper=None, group_id=None, all=False, apply=False, undo=str(a.get("batch_id") or "")),
            ),
            [],
        )
    if name == "set_question_annotation":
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
    if name == "export_question_annotations":
        return (cmd_annotations(client, _ns(annotations_command="export", file=str(a.get("path") or ""))), [])
    if name == "import_question_annotations":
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
    if name == "list_tags":
        return cmd_tags(client, _ns(kind=a.get("kind"))), []
    if name == "scan_duplicates":
        return cmd_dedup(client, _ns()), []
    if name == "bind_variants":
        return cmd_variants(client, _ns(variants_command="bind", questions=list(a.get("question_ids") or []))), []
    if name == "unbind_variant":
        return cmd_variants(client, _ns(variants_command="unbind", question=str(a.get("question_id") or ""))), []
    if name == "list_onenote_notes":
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
    if name == "read_onenote_note":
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
    if name == "open_onenote_note":
        return cmd_onenote(client, _ns(onenote_command="open", ref=[str(a.get("ref") or "")])), []
    if name == "create_onenote_note":
        return cmd_onenote(client, _ns(onenote_command="create", ref=[str(a.get("ref") or "")])), []
    if name == "list_exam_usage":
        return cmd_usage(client, _ns(limit=int(a.get("limit") or 20))), []
    if name == "list_drafts":
        return cmd_drafts(client, _ns(drafts_command="list")), []
    if name == "get_draft":
        return cmd_drafts(client, _ns(drafts_command="show", draft_id=str(a.get("draft_id") or ""))), []
    if name == "save_draft":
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
    if name == "export_paper":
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
    if name == "create_backup":
        return cmd_backup(client, _ns(dest=a.get("dest"), papers=a.get("papers"), folders=a.get("folders"))), []
    if name == "configure_features":
        return cmd_features(client, _ns(enable=a.get("enable"), disable=a.get("disable"))), []
    if name == "list_enrichment_tasks":
        return cmd_enrich_tasks(client, _ns(ids=a.get("ids"), limit=a.get("limit", 50))), []
    if name == "configure_enrichment_auto":
        return cmd_enrich_auto(client, _ns(tags=a.get("tags"), answer=a.get("answer"))), []
    if name == "prepare_enrichment":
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
    if name == "submit_enrichment":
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
    if name == "claim_work":
        return cmd_claim(
            client, _ns(limit=a.get("limit", 10), kinds=a.get("kinds"), ids=a.get("ids"), agent=a.get("agent"))
        ), []
    if name == "release_work":
        return cmd_release(client, _ns(job_id=a.get("ids"), agent=a.get("agent"))), []
    if name == "propose_question_change":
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
    if name == "import_solutions":
        body = {
            "items": list(a.get("items") or []),
            "overwrite": bool(a.get("overwrite", False)),
            "dry_run": bool(a.get("dry_run", False)),
            "agent": a.get("agent") or client.agent,
        }
        if a.get("note") is not None:
            body["note"] = a["note"]
        return client.post("/api/library/solutions/batch", body, timeout=120), []
    if name == "list_solution_batches":
        limit = int(a.get("limit") or 20)
        return client.get(f"/api/library/solutions/batches?limit={limit}"), []
    if name == "undo_solutions":
        body = {}
        if a.get("batch_id"):
            body["batch_id"] = a["batch_id"]
        return client.post("/api/library/solutions/undo", body), []
    if name == "read_workbench":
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
    if name == "decide_workbench_proposal":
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
    if name == "decide_workbench_batch":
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
    if name == "edit_library_question":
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
    if name == "list_library_trash":
        return cmd_library_trash(client, _ns(summary=bool(a.get("summary", False)))), []
    if name == "withdraw_library_question":
        return cmd_withdraw(client, _ns(refs=list(a.get("refs") or []))), []
    if name == "restore_library_question":
        return cmd_restore(client, _ns(refs=list(a.get("refs") or []))), []
    if name == "purge_library_question":
        return cmd_purge(client, _ns(refs=list(a.get("refs") or []), confirm=bool(a.get("confirm", False)))), []
    if name == "stage_figure_restoration":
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
    if name == "material_handoff":
        return cmd_handoff(client, _ns(paper_id=a.get("paper_id"))), []
    if name == "look_at_screen":
        params = {
            "detail": "full" if a.get("detail") == "full" else "summary",
            "focus": str(a.get("focus") or ""),
            "wait": max(0, min(int(a.get("wait") or 0), 3)),
            "tab": str(a.get("tab") or ""),
        }
        data = ui_get(client, "/api/ui/agent/state?" + urllib.parse.urlencode(params), timeout=15)
        return {"__mcp_text__": str(data.get("text") or ""), "meta": data.get("meta") or {}}, []
    if name == "wait_for_screen_change":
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
    if name == "where_is_the_teacher":
        return cmd_whereami(client, _ns()), []
    if name == "list_folders":
        return client.get("/api/library/folders"), []
    if name == "manage_folder":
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
    if name == "apply_folder_tree":
        body = {k: v for k, v in a.items() if v is not None}
        body["action"] = "apply_tree"
        return client.post("/api/library/folders", body), []
    if name == "set_question_sections":
        return client.post(
            "/api/library/folders",
            {
                "action": "set_section",
                "section": a.get("section"),
                "question_ids": a.get("question_ids"),
                "items": a.get("items"),
            },
        ), []
    if name == "update_paper_folder":
        paper = find_paper(client, a.get("paper", ""))
        body = {}
        if a.get("name") is not None:
            body["name"] = a["name"]
        if a.get("material_type") is not None:
            body["material_type"] = a["material_type"]
        if not body:
            raise CliError("请提供 name 或 material_type")
        return client.patch(f"/api/papers/{paper['id']}", body), []
    if name == "manage_tag_groups":
        if a.get("action") == "list":
            return client.get("/api/library/tag-groups"), []
        return client.post("/api/library/tag-groups", a), []
    if name == "get_paper_pages":
        result = cmd_pages(
            client, _ns(paper=a.get("paper", ""), pages=a.get("pages"), grid=bool(a.get("grid")), out=None)
        )
        all_paths = list(result.get("image_paths") or [])
        attached = all_paths[:8]
        result["attached_count"] = len(attached)
        result["truncated"] = len(all_paths) > 8
        return result, attached
    if name == "get_paper_blocks":
        return cmd_blocks(client, _ns(paper=a.get("paper", ""), pages=a.get("pages"))), []
    if name == "cut_questions":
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
    if name == "edit_question_layout":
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
    if name == "confirm_paper_structure":
        return cmd_confirm_structure(client, _ns(paper=a.get("paper", ""), wait=False, timeout=0)), []
    if name == "read_cut_questions":
        return cmd_read_cuts(
            client,
            _ns(
                paper=a.get("paper", ""),
                cards=a.get("cards") or [],
                wait=bool(a.get("wait")),
                timeout=int(a.get("timeout") or 1800),
            ),
        ), []
    raise CliError(f"没有这个工具：{name}")


def mcp_reply(message_id, result=None, error=None) -> dict:
    reply = {"jsonrpc": "2.0", "id": message_id}
    if error is not None:
        reply["error"] = error
    else:
        reply["result"] = result
    return reply


def mcp_handle(client: Client, message: dict, *, profile: str | None = None) -> dict | None:
    method = message.get("method")
    message_id = message.get("id")
    if message_id is None:  # notifications need no answer
        return None
    params = message.get("params") or {}
    if method == "initialize":
        client_name = (params.get("clientInfo") or {}).get("name")
        if client_name and not os.environ.get("TIYOUJU_AGENT"):
            client.agent = str(client_name)[:40]
        return mcp_reply(
            message_id,
            {
                "protocolVersion": params.get("protocolVersion") or "2025-06-18",
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "tiyouju", "title": "题有据", "version": VERSION},
                "instructions": CORE_INSTRUCTIONS if resolve_mcp_profile(profile) == "core" else MCP_INSTRUCTIONS,
            },
        )
    if method == "ping":
        return mcp_reply(message_id, {})
    if method == "tools/list":
        return mcp_reply(
            message_id,
            {
                "tools": [
                    {"name": name, "description": description, "inputSchema": schema}
                    for name, description, schema in mcp_tools_for_profile(profile)
                ]
            },
        )
    if method == "tools/call":
        name = params.get("name", "")
        try:
            result, image_paths = mcp_call(client, name, params.get("arguments") or {}, profile=profile)
        except CliError as error:
            if error.error_code or error.details:
                err_obj = {"error": str(error)}
                if error.error_code:
                    err_obj["code"] = error.error_code
                if error.details:
                    err_obj.update(error.details)
                text = json.dumps(err_obj, ensure_ascii=False)
            else:
                text = str(error)
            return mcp_reply(message_id, {"content": [{"type": "text", "text": text}], "isError": True})
        if isinstance(result, dict) and "__mcp_text__" in result:
            content = [{"type": "text", "text": str(result.get("__mcp_text__") or "")}]
            meta = result.get("meta")
            if meta:
                content.append({"type": "text", "text": json.dumps(meta, ensure_ascii=False, indent=1)})
        else:
            content = [{"type": "text", "text": json.dumps(result, ensure_ascii=False, indent=1)}]
        for path in image_paths:
            content.append(
                {
                    "type": "image",
                    "mimeType": "image/png",
                    "data": base64.b64encode(Path(path).read_bytes()).decode("ascii"),
                }
            )
        return mcp_reply(message_id, {"content": content, "isError": False})
    return mcp_reply(message_id, error={"code": -32601, "message": f"Method not found: {method}"})


def run_mcp(client: Client, stdin=None, stdout=None, *, profile: str | None = None) -> int:
    resolved_profile = resolve_mcp_profile(profile)
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            reply = mcp_reply(None, error={"code": -32700, "message": "Parse error"})
        else:
            if not isinstance(message, dict):
                reply = mcp_reply(None, error={"code": -32600, "message": "Invalid request"})
            else:
                try:
                    reply = mcp_handle(client, message, profile=resolved_profile)
                except Exception as error:  # keep the server alive for the next call
                    reply = mcp_reply(message.get("id"), error={"code": -32603, "message": str(error)})
        if reply is not None:
            stdout.write(json.dumps(reply, ensure_ascii=False) + "\n")
            stdout.flush()
    return 0
