"""MCP 工具注册表底座：统一管理档位、说明、通用 schema 构造器与工具注册。"""

from __future__ import annotations

import argparse
from collections.abc import Callable
from typing import Any

from ..core import Client

McpHandler = Callable[[Client, dict[str, Any], str | None], tuple[dict | list, list[str]]]

MCP_PROFILES = ("compact", "core", "full")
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
        "get_question_detail",
        "search_library",
        "library_stats",
        "list_folders",
        "manage_folder",
        "list_tags",
        "import_solutions",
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


CORE_INSTRUCTIONS = (
    "题有据。优先帮用户省软件里的付费 API 额度："
    "① 常规小卷（≤8 页）且你自身支持看图时，默认优先由你亲自看图直录（用当前助手自带/免费额度，不消耗软件看图 API）："
    "upload_paper(parse_mode='manual'；若软件配了免费 MinerU 且获云授权可传 parse_mode='mineru', scan_only=true, allow_cloud=true 只扫高精度框) "
    "→ get_paper_pages(grid=true) 看原页图 → cut_questions(带 stem/options/regions/figures, snap_blocks=true) 一次落库；"
    "② 大卷（>8 页，防撑爆对话上下文）、当前客户端不能看图、或用户明确要求交给软件后台跑时，改用 fast_intake_paper(paths=[...], allow_cloud=true) 整页直出。"
    "按需用 capabilities 查询当前工具和版本。读题用 locate_question，批改用 read_onenote_note，录题前先读 intake/fast；"
    "收到豆包手机版「多题」高亮截图时先读 skill_guide(topic='multiquestion') 逐块过滤直录，勿直接整页 fast_intake_paper；"
    "豆包多题与常规拍照/截图新录题只要含线稿配图且当前助手具备修图通道（用户未声明不清稿），按 skill_guide(topic='figures') 默认自动清稿，自检通过后直接挂入本次新录题卡并附左右对照图（无需用户提醒或前置追问，原卷原图只读保留，文字公式裁片不做 AI 清稿；旧题库批量换图仍先预览确认）。"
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
    "传入 stem 直接落库为 text_source=assistant 题卡（跳过内置 OCR 队列），原卷有 MinerU/本地版面块时 snap_blocks=true 会纯本机把粗框与配图吸附到高精度块上。"
    "局部微调用 edit_question_layout；后续核对、清图、通过与入库直接走 show_card / batch_fix_cards / set_figures / approve_cards / publish_paper。\n"
    "【第 2 顺位（大卷 >8 页 / 当前客户端不能看图 / 用户明确要求软件后台跑）：软件内置看图模型整页直出】"
    "大卷塞进对话会撑爆上下文，或纯文本客户端无法看图时，先 skill_guide(topic='fast')，再调用 fast_intake_paper(paths=[...], allow_cloud=true)"
    "（须先得到使用者明确云授权；已有 scan-only 试卷可传 paper 续跑/等待）。它调用软件「API 配置」里的看图模型，2 并发滑动窗口一次完成上传、块引导整页单遍直出、"
    "规则后处理和黄卡局部放大重读，返回待核对题卡、疑点列表和调用统计。随后用 list_cards(filter=todo) / show_card(cards=[...]) "
    "对照原卷核对，batch_fix_cards 一次改字，set_figures 处理配图，核对无误后直接用 approve_cards / publish_paper 审核入库（如实记录 AI 来源，不冒充人工）。\n"
    "题库与资料补充说明：\n"
    "- 豆包手机版「多题」高亮截图（半透明亮框 + 圆形数字标）不要整页跑 fast_intake_paper：先调用 skill_guide(topic='multiquestion')，过滤技巧点拨/解析块并避开圆标猜字后再 cut_questions 直录；豆包多题与常规拍照/截图新录题只要含线稿配图且当前助手具备修图能力（用户未声明不清稿），按 skill_guide(topic='figures') 默认自动清稿（去高亮框底色/底灰/手写/摆正），自检通过后直接挂入本次新录题卡并附左右对照图，无需用户提醒或前置追问（原卷原图保留，文字公式裁片不做 AI 清稿；旧题库批量换图仍先确认）。\n"
    "- 遇 needs_grouping（题号重启/疑似合订卷）先看 structure.suggested_scopes，确认是同一份资料用 confirm_paper_structure，确实是多份交用户拆分；客户端 HTTP 500/502/503/504 会自动重试 2 次。\n"
    "- 不要索取或输出密钥；缺密钥请使用者在软件「设置 → API 配置」里填写。题型未定（type_blocked）的题先用 fix_card 只传 type 定型再通过。\n"
    "- 用户需要补标签或参考答案时，当前助手可自己完成（configure_features 打开开关 → list_enrichment_tasks / claim_work → prepare_enrichment → submit_enrichment，按每个 kind 的 fingerprint 提交，干不完 release_work 交回）；自动排队默认关闭，仅在明确授权后用 configure_enrichment_auto 设置。\n"
    "- 已经入库的题可直接用 edit_library_question 改题面/选项/题型/正文模式/配图/原卷范围/答案解析并直接生成新版本生效（如实记录 AI 来源）；也可选用 propose_question_change 交提案后用 decide_workbench_proposal / decide_workbench_batch 采纳并直接发布生效。\n"
    "- read_workbench(include_images=true) 可在读待处理提案时把题目原图/配图作为图片内容块附回（默认附带最多 12 张，可用 max_images 调整）。\n"
    "- 撤回入库/查看回收站/恢复/永久删除用 withdraw_library_question / list_library_trash / restore_library_question / purge_library_question（永久删除必须 confirm=true，不可恢复）。\n"
    "- 严禁用 propose_question_change 批量灌整本答案书：批量写入标准答案书/官方解析必须使用 import_solutions（直接写入版本化解析层、默认保护已有解析且支持 undo_solutions 整批撤销）。\n"
    "- 整理文件夹（list_folders / manage_folder / apply_folder_tree / set_question_sections / update_paper_folder / manage_tag_groups）直接生效并支持撤销。\n"
    "- where_is_the_teacher 查看用户此刻在改哪道题，用户正在改的题绕开；look_at_screen / wait_for_screen_change 仅用于只读界面调试（现行 Eagle 界面没有独立「助手工作台」入口）。\n"
    "- 共研、查重、OneNote 与组卷导出：library_stats / locate_question / get_question_detail / search_library / list_tags / scan_duplicates / link_questions / unlink_questions / get_question_tree / bind_variants / unbind_variant；OneNote 用 list_onenote_notes / read_onenote_note / open_onenote_note / create_onenote_note；组卷导出用 list_exam_usage / list_drafts / get_draft / save_draft / export_paper / create_backup。\n"
)


def _schema(properties: dict, required: list[str] | None = None) -> dict:
    return {"type": "object", "properties": properties, "required": required or [], "additionalProperties": False}


PAPER = {"type": "string", "description": "试卷：编号（前 8 位即可）、latest（最新一份）或名字里的一段"}
CARD = {"type": "string", "description": '题号，例如 "9"；题号重复时用 "#题卡编号"'}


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


class McpRegistry:
    """将 MCP 工具的 schema 定义与执行函数绑定为单一真相来源。"""

    def __init__(self) -> None:
        self.tools: list[tuple[str, str, dict]] = []
        self.handlers: dict[str, McpHandler] = {}

    def add(self, name: str, description: str, schema: dict, handler: McpHandler) -> None:
        if name in self.handlers:
            raise ValueError(f"重复注册 MCP 工具：{name}")
        self.tools.append((name, description, schema))
        self.handlers[name] = handler
