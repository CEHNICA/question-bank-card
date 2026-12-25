"""命令行命令表：参数解析、命令与输出格式的对应关系。"""

from __future__ import annotations

import argparse
import os

from .assistant import (
    ENRICH_FEATURES,
    ENRICH_KINDS,
    cmd_backup,
    cmd_claim,
    cmd_enrich,
    cmd_features,
    cmd_handoff,
    cmd_propose,
    cmd_release,
    cmd_solutions,
    cmd_stage_figure,
    cmd_whereami,
    cmd_workbench,
    show_backup,
    show_handoff,
    show_solutions,
    show_stage_figure,
    show_workbench,
)
from .capabilities import cmd_capabilities, cmd_lan_status
from .core import DEFAULT_AGENT, FILTERS, TYPES, VERSION
from .fast_intake import cmd_fast_intake, show_fast_intake
from .figures_batch import cmd_figures_apply, cmd_figures_export, show_figures_apply, show_figures_export
from .folders import SORT_MODES, cmd_folders, show_folders
from .ingest import (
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
    cmd_show,
    cmd_unapprove,
    cmd_upload,
    cmd_wait,
    show_approve,
    show_batch_fix,
    show_card,
    show_cards,
    show_figure_layout,
    show_figures,
    show_fix,
    show_layout_check,
    show_papers,
    show_publish,
    show_reread,
    show_unapprove,
    show_upload,
    show_wait,
)
from .library import (
    cmd_annotate,
    cmd_annotations,
    cmd_clear_ai_answers,
    cmd_dedup,
    cmd_detail,
    cmd_drafts,
    cmd_edit_library,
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
    show_annotate,
    show_annotations,
    show_clear_ai_answers,
    show_dedup,
    show_detail,
    show_drafts,
    show_edit_library,
    show_export,
    show_library,
    show_library_trash,
    show_links,
    show_locate,
    show_onenote,
    show_purge,
    show_regroup,
    show_relation,
    show_restore,
    show_stats,
    show_tags,
    show_usage,
    show_variants,
    show_withdraw,
)
from .mcp import MCP_PROFILES
from .scanning import (
    cmd_blocks,
    cmd_confirm_structure,
    cmd_cut,
    cmd_layout,
    cmd_pages,
    cmd_read_cuts,
    show_blocks,
    show_confirm_structure,
    show_cut,
    show_layout,
    show_pages,
    show_read_cuts,
)
from .startup import (
    CHECKERS,
    PLANS,
    READERS,
    SKILL_TOPICS,
    cmd_assistant_setup,
    cmd_config,
    cmd_mcp_config,
    cmd_provider_check,
    cmd_setup_agents,
    cmd_skill,
    cmd_skill_pack,
    cmd_start,
    cmd_status,
    show_config,
    show_mcp_config,
    show_provider_check,
    show_setup_agents,
    show_skill,
    show_skill_pack,
    show_status,
)
from .ui import cmd_ui, show_ui

SHOWERS = {
    "status": show_status,
    "config": show_config,
    "provider-check": show_provider_check,
    "papers": show_papers,
    "upload": show_upload,
    "wait": show_wait,
    "pages": show_pages,
    "blocks": show_blocks,
    "cut": show_cut,
    "layout": show_layout,
    "confirm-structure": show_confirm_structure,
    "read-cuts": show_read_cuts,
    "cards": show_cards,
    "show": show_card,
    "fix": show_fix,
    "batch-fix": show_batch_fix,
    "figures": show_figures,
    "figures-export": show_figures_export,
    "figures_export": show_figures_export,
    "figures-apply": show_figures_apply,
    "figures_apply": show_figures_apply,
    "figure-layout": show_figure_layout,
    "figure_layout": show_figure_layout,
    "layout-check": show_layout_check,
    "layout_check": show_layout_check,
    "approve": show_approve,
    "publish": show_publish,
    "unapprove": show_unapprove,
    "reread": show_reread,
    "library": show_library,
    "edit-library": show_edit_library,
    "library-trash": show_library_trash,
    "withdraw": show_withdraw,
    "restore": show_restore,
    "purge": show_purge,
    "locate": show_locate,
    "onenote": show_onenote,
    "stats": show_stats,
    "detail": show_detail,
    "links": show_links,
    "annotate": show_annotate,
    "annotations": show_annotations,
    "clear-ai-answers": show_clear_ai_answers,
    "relation": show_relation,
    "regroup": show_regroup,
    "tags": show_tags,
    "usage": show_usage,
    "drafts": show_drafts,
    "export": show_export,
    "dedup": show_dedup,
    "variants": show_variants,
    "backup": show_backup,
    "folders": show_folders,
    "solutions": show_solutions,
    "workbench": show_workbench,
    "stage-figure": show_stage_figure,
    "handoff": show_handoff,
    "skill": show_skill,
    "fast-intake": show_fast_intake,
    "setup-agents": show_setup_agents,
    "mcp-config": show_mcp_config,
    "skill-pack": show_skill_pack,
    "ui": show_ui,
}

# ---------------------------------------------------------------- 入口

WORKFLOW = """\
处理一份试卷的标准步骤（详见 skills/tiyouju/SKILL.md）：
  1. tiyouju status                         看软件开没开、密钥填没填（缺什么、去哪免费申请）
  2. 常规 ≤8 页且当前助手能看图：tiyouju upload 卷子.pdf --parse-mode manual（或 --parse-mode mineru --scan-only --wait）→ pages --grid → cut --snap-blocks（省软件 API 额度）
     大卷（>8 页）/ 纯文本客户端 / 软件后台跑：tiyouju fast-intake 卷子.pdf --allow-cloud --json（需明确云授权）
  3. tiyouju cards latest --filter todo     列出需要逐题核对的题
  4. tiyouju show latest 9                  看第 9 题：文字 + 原卷截图（打开图片逐字对照）
  5. tiyouju fix latest 9 --stem-file 9.txt 不对就改；配图用 figures
  6. tiyouju approve latest 9               对了就打勾（记为 AI 通过）
  7. tiyouju approve latest --green         绿卡抽查后一起通过
  8. tiyouju publish latest                 入库
标签/参考答案由当前助手自己完成（不需要豆包API）：按用户需求 features --enable，再 enrich prepare / submit 写回附加内容，仍待核对。
批量的活先 claim 领一批（每道活带到期时间，助手没了活会自己回到池子里），干不完用 release 交回。
已经入库的题可直接用 edit-library 改题面/选项/配图/答案解析并直接生成新版本生效（如实记录 AI 来源）；也可选用 propose 交提案后用 workbench --accept/--reject 自己处理并发布生效。
撤回/回收站/恢复/永久删除用 withdraw / library-trash / restore / purge --confirm；永久删除不可恢复，确认目标后再执行。
whereami 告诉你老师此刻在哪、你刚提的有没有被否决。
界面调试用 `tiyouju ui` 看当前屏幕的文字快照（只读，不替代题库操作）；`tiyouju ui history` 看最近操作与报错。现行 Eagle 界面没有独立「助手工作台」入口，提案在助手对话里用 workbench 处理。
没有看图读题的密钥：征得使用者同意后 tiyouju config --reader assistant，题卡先用 MinerU 的文字，由你逐题核对。
每个命令加 --json 输出 JSON（纯 ASCII，中文写成 \\uXXXX，任何终端都不会乱码）。
退出码：0 成功，1 出错，2 题有据没打开，3 需要使用者处理。"""


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="tiyouju",
        description="题有据的命令行：让 AI 助手上传、核对、修改、通过、入库试卷。",
        epilog=WORKFLOW,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--version", action="version", version=f"tiyouju {VERSION}")
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--json", action="store_true", help="输出 JSON")
    common.add_argument(
        "--agent",
        default=os.environ.get("TIYOUJU_AGENT") or DEFAULT_AGENT,
        help="你是谁（显示在“××通过”上），默认“AI 助手”，例如 --agent 豆包",
    )
    sub = parser.add_subparsers(dest="command", metavar="命令")

    discovery = sub.add_parser("capabilities", parents=[common], help="查版本、实际可用命令和 MCP 工具")
    discovery.add_argument("--query", default="", help="按关键词查询说明和参数")
    discovery.add_argument("--profile", choices=MCP_PROFILES, help="按 MCP 档位筛选工具")
    discovery.add_argument("--offline", action="store_true", help="只查本地工具清单，不连接主程序")
    sub.add_parser("lan-status", parents=[common], help="只读检查局域网监听和白板协作，不显示配对码")
    sub.add_parser("status", parents=[common], help="看软件是否在运行、密钥是否填好")
    config = sub.add_parser("config", parents=[common], help="看或改读题方式（不碰密钥；改之前先问使用者）")
    config.add_argument(
        "--reader", choices=READERS, help="谁来读题：assistant＝AI 助手读题（只要 MinerU）；或一家看图读题服务"
    )
    config.add_argument("--checker", choices=CHECKERS, help="谁来复核：auto＝自动选另一家")
    config.add_argument("--minimax-plan", choices=PLANS, help="MiniMax 会员档位")
    check = sub.add_parser(
        "provider-check", parents=[common], help="用真 Key 测一家看图服务现在能不能用（发一张合成小图，消耗少量额度）"
    )
    check.add_argument("service", nargs="?", help="要测的服务，例如 opencode_go、modelscope、minimax")
    check.add_argument("--all", action="store_true", help="把已经填了密钥的几家都测一遍")
    start = sub.add_parser("start", parents=[common], help="打开题有据")
    start.add_argument("--timeout", type=int, default=90)
    finish = sub.add_parser(
        "assistant-setup", parents=[common], help="核实安装并给出收尾问题；技能和桌面图标只按明确选项修改"
    )
    finish.add_argument("--skill-dir", help="已确认的绝对技能父目录；确认安装后才填写，不猜测助手目录")
    finish.add_argument("--replace-skill", action="store_true", help="明确同意替换不同内容的技能，先保留恢复备份")
    finish.add_argument("--desktop", choices=["show", "hide"], help="使用者选择后显示或隐藏题有据自己的桌面图标")
    skill = sub.add_parser("skill", parents=[common], help="输出与当前安装版一致的 AI Agent 接管指南")
    skill.add_argument(
        "--topic",
        choices=list(SKILL_TOPICS),
        help="只读指定主题。start 导航，fast 快速录卷，export 豆包端到端成卷，connect 版本与连接，intake 录题，figures 配图清稿，onenote-review 批改",
    )
    agents = sub.add_parser(
        "setup-agents", parents=[common], help="自动同步技能、MCP 到本机国际与国内 AI Agent 并配置 PATH"
    )
    agents.add_argument("--home", help="指定用户主目录（默认当前用户目录）")
    agents.add_argument("--appdata", help="指定 Roaming AppData 目录（默认当前用户 APPDATA）")
    agents.add_argument("--no-path", action="store_true", help="只同步技能与 MCP，不修改用户 PATH")
    agents.add_argument("--no-mcp", action="store_true", help="只同步技能与 PATH，不写入客户端 MCP 配置")
    agents.add_argument(
        "--replace", action="store_true", help="替换已存在的自定义 tiyouju 技能或同名 MCP 项（保留备份）"
    )
    agents.add_argument("--quiet", action="store_true", help="静默执行，安装器调用时隐藏文本输出")
    mcp_cfg = sub.add_parser("mcp-config", parents=[common], help="输出标准 MCP JSON 配置并检测本机客户端接入状态")
    mcp_cfg.add_argument("--command-name", action="store_true", help="使用简洁命令名 tiyouju 而不是完整 EXE 路径")
    mcp_cfg.add_argument("--home", help="指定用户主目录（默认当前用户目录）")
    mcp_cfg.add_argument("--appdata", help="指定 Roaming AppData 目录（默认当前用户 APPDATA）")
    pack = sub.add_parser(
        "skill-pack",
        parents=[common],
        help="生成可直接拖入豆包电脑版 / WorkBuddy / MiniMax Agent 导入的 tiyouju-skill.zip",
    )
    pack.add_argument("--out", help="输出文件路径或目标目录（默认软件数据目录下的 skills/tiyouju-skill.zip）")
    sub.add_parser("papers", parents=[common], help="列出试卷")

    upload = sub.add_parser("upload", parents=[common], help="上传 PDF、Word，或几张照片合成一份")
    upload.add_argument("files", nargs="+")
    upload.add_argument("--book", action="store_true", help="是一本书/讲义")
    upload.add_argument(
        "--parse-mode",
        choices=["auto", "manual", "native", "mineru"],
        default="auto",
        help="默认auto本地优先；manual手工；native本地文字PDF；mineru明确云解析",
    )
    upload.add_argument("--allow-cloud", action="store_true", help="同意auto在本地无可靠题卡时尝试已配置的MinerU")
    upload.add_argument("--cut-only", action="store_true", help="只切题不调用看图识读，保留原图题卡")
    upload.add_argument(
        "--scan-only", action="store_true", help="仅保留原页与版面扫描块(blocks)，跳过自动切题与分组停在READY"
    )
    upload.add_argument(
        "--archive-only", action="store_true", help="仅收档入库（跳过切题与识读队列），原卷立即就绪供浏览和按需抽题"
    )
    upload.add_argument("--wait", action="store_true", help="上传后等它读完")
    upload.add_argument("--timeout", type=int, default=3600)

    fast_intake = sub.add_parser(
        "fast-intake",
        parents=[common],
        help="调用软件内置看图模型整页直出试卷（适合 >8 页大卷、纯文本客户端或指定软件后台跑；≤8 页且助手能看图时优先 cut --snap-blocks 省软件额度）",
    )
    fast_intake.add_argument("files", nargs="*", help="试卷照片/PDF/Word；与 --paper 二选一")
    fast_intake.add_argument("--paper", help="已有试卷编号、latest 或名字片段；与文件二选一")
    fast_intake.add_argument("--book", action="store_true", help="是一本教材/讲义而不是一份试卷")
    fast_intake.add_argument(
        "--parse-mode",
        choices=["auto", "native", "mineru"],
        default="auto",
        help=(
            "native 不调用/不等待 MinerU（有本地文字层用块，扫描件直接纯视觉）；"
            "mineru 明确云解析，后端统一等一次块走块引导基线；"
            "auto 配置了 MinerU 时后台扫描（是否等块取决于 --strategy）"
        ),
    )
    fast_intake.add_argument(
        "--strategy",
        choices=["auto", "block_guided", "vision_then_snap"],
        default="auto",
        help=(
            "整页直出策略：block_guided 后端单次等块后块引导；"
            "vision_then_snap 不等块立即纯视觉，MinerU 块落库后只做本地几何校准不重调模型；"
            "auto 沿用默认策略"
        ),
    )
    fast_intake.add_argument(
        "--allow-cloud",
        action="store_true",
        help="必需：明确同意把原卷发送给当前配置的看图模型（只生成待核对题卡，不自动通过/入库）",
    )
    fast_intake.add_argument("--budget", type=int, default=None, help="总调用上限（最多 200；默认按页数自动估算）")
    fast_intake.add_argument("--timeout", type=int, default=900, help="等待完成的最多秒数，默认 900；超时后再运行可继续等")

    pages_p = sub.add_parser("pages", parents=[common], help="导出原页高清图（可选叠加 0–1000 网格）")
    pages_p.add_argument("paper")
    pages_p.add_argument("--pages", help="页码或范围（从0起，如 0,1 或 0-3）")
    pages_p.add_argument("--grid", action="store_true", help="在返回副本上叠加 0–1000 归一化坐标网格")
    pages_p.add_argument("--out", help="图片存到哪个文件夹（默认临时文件夹）")

    blocks_p = sub.add_parser("blocks", parents=[common], help="查看资料的 MinerU / 本地 PDF 版面扫描块及 bbox")
    blocks_p.add_argument("paper")
    blocks_p.add_argument("--pages", help="可选过滤页码（从0起，如 0,1 或 0-5）")

    cut_p = sub.add_parser("cut", parents=[common], help="由助手自主批量切分题卡（支持直录文字跳过OCR或原图双轨）")
    cut_p.add_argument("paper")
    cut_p.add_argument("--file", help="UTF-8 JSON 路径（- 表示标准输入）：含 questions 列表及 replace_scope 等选项")
    cut_p.add_argument("--region", action="append", help="单题框选区域：页码:x0,y0,x1,y1，可传多次表示跨栏/跨页")
    cut_p.add_argument("--figure", action="append", help="配图框选：[槽位:]页码:x0,y0,x1,y1（槽位默认 stem）")
    cut_p.add_argument("--confirm-no-figure", action="store_true", help="确认本题无印刷配图")
    cut_p.add_argument("--number", type=int, help="题号（不传按题组自动递增）")
    cut_p.add_argument("--section", help="章节小节目录（如 第1章/例题）")
    cut_p.add_argument("--group-id", type=int, help="指定所属 QuestionGroup ID")
    cut_p.add_argument("--group-title", help="按标题匹配或自动创建章节题组")
    cut_p.add_argument("--source-kind", choices=["example", "exercise", "manual", "unknown"])
    cut_p.add_argument("--type", choices=list(TYPES), help="题型")
    cut_p.add_argument("--stem", help="助手直录题干（传入则跳过内置 OCR 队列，写为 text_source=assistant）")
    cut_p.add_argument("--stem-file", help="从 UTF-8 文本文件读题干")
    cut_p.add_argument("--option", action="append", help="选项：A=内容")
    cut_p.add_argument("--answer", help="原卷参考答案")
    cut_p.add_argument("--analysis", help="原卷参考解析")
    cut_p.add_argument("--origin", help="题源")
    cut_p.add_argument(
        "--snap-blocks",
        action="store_true",
        help="若原卷已有 MinerU/本地版面块，自动把助手提供的粗框与配图吸附到版面块（纯本机对齐，不重调模型）",
    )
    cut_p.add_argument(
        "--replace-scope",
        choices=["none", "page", "group", "paper", "question_ids"],
        default="none",
        help="重切旧草稿范围（绝不覆盖已审核、已入库或已编辑题卡）",
    )
    cut_p.add_argument("--replace-pages", help="replace-scope=page 时指定页码（如 0,1）")
    cut_p.add_argument("--replace-group-id", type=int, help="replace-scope=group 时指定题组 ID")
    cut_p.add_argument("--replace-question-ids", help="replace-scope=question-ids 时逗号分隔的题目 ID")
    cut_p.add_argument("--layout-revision", type=int, help="乐观锁布局版本号")

    layout_p = sub.add_parser("layout", parents=[common], help="调整已切题卡的原卷范围、题号、拆题、合题或撤销")
    layout_sub = layout_p.add_subparsers(dest="layout_action", required=True, metavar="布局动作")
    lr = layout_sub.add_parser("regions", parents=[common], help="调整一道题的原卷框选范围")
    lr.add_argument("paper")
    lr.add_argument("card")
    lr.add_argument("--region", action="append", required=True, help="新区域：页码:x0,y0,x1,y1")
    ln = layout_sub.add_parser("renumber", parents=[common], help="修改一道题的题号")
    ln.add_argument("paper")
    ln.add_argument("card")
    ln.add_argument("number", type=int)
    ls = layout_sub.add_parser("split", parents=[common], help="把一道题拆成多道")
    ls.add_argument("paper")
    ls.add_argument("card")
    ls.add_argument(
        "--part", action="append", help="拆出的一道题区域（多片段用 ; 分隔）：p:x0,y0,x1,y1[;p:x0,y0,x1,y1]"
    )
    ls.add_argument("--file", help="自定义 split targets JSON 文件")
    lm = layout_sub.add_parser("merge", parents=[common], help="把同题组多道题合并成一道")
    lm.add_argument("paper")
    lm.add_argument("cards", nargs="+")
    lm.add_argument("--number", type=int, help="合并后的题号（默认取首题）")
    lu = layout_sub.add_parser("undo", parents=[common], help="撤销最近一次（或指定）原卷切题/布局操作")
    lu.add_argument("paper")
    lu.add_argument("--operation-id", help="指定操作 UUID")

    # confirm-structure：题号重启/疑似合订卷卡在 NEEDS_GROUPING 时，确认是同一份资料并继续切题
    cs = sub.add_parser(
        "confirm-structure",
        parents=[common],
        help="确认题号重启的资料是同一份（重复题号分属不同题组），从等待确认资料结构继续切题",
    )
    cs.add_argument("paper")
    cs.add_argument("--wait", action="store_true", help="确认后等待切题识读完成")
    cs.add_argument("--timeout", type=int, default=1800)

    rc_p = sub.add_parser(
        "read-cuts", parents=[common], help="将已切好但还是原图（source_image）的题卡提交给内置看图模型识读"
    )
    rc_p.add_argument("paper")
    rc_p.add_argument("cards", nargs="*", help="指定题号或 #id（不传则识读全部待识读原图题卡）")
    rc_p.add_argument("--wait", action="store_true", help="提交后等待识读完成")
    rc_p.add_argument("--timeout", type=int, default=1800)

    wait = sub.add_parser("wait", parents=[common], help="等一份试卷读完")
    wait.add_argument("paper")
    wait.add_argument("--timeout", type=int, default=3600)

    cards = sub.add_parser("cards", parents=[common], help="列出题卡和疑点")
    cards.add_argument("paper")
    cards.add_argument(
        "--filter",
        choices=FILTERS,
        default="all",
        help="todo 需逐题核对；green 识读完成未通过；approved；ai；human；all",
    )
    cards.add_argument("--summary", action="store_true", help="只输出状态与疑点类型汇总统计，不逐题列出详细题卡")

    show = sub.add_parser("show", parents=[common], help="看一道或几道题：文字、疑点，并把原卷截图和配图存成图片")
    show.add_argument("paper")
    show.add_argument("card", nargs="+", help="题号，可一次传多个（如 3 5 12）；多题只取一次试卷详情")
    show.add_argument("--out", help="图片存到哪个文件夹（默认临时文件夹）")
    show.add_argument("--no-images", action="store_true")

    fix = sub.add_parser("fix", parents=[common], help="改字（公式用 $...$ 的 LaTeX）")
    fix.add_argument("paper")
    fix.add_argument("card")
    fix.add_argument("--stem", help="新题干；写 - 从标准输入读")
    fix.add_argument("--stem-file", help="从 UTF-8 文本文件读题干（中文和公式多时推荐）")
    fix.add_argument("--option", action="append", help="改选项：A=内容，可写多次")
    fix.add_argument("--clear-option", action="append", help="删掉一个选项，例如 E")
    fix.add_argument("--type", choices=list(TYPES), help="只给 --type 时只改题型（题型没读出来的题要先选题型才能通过）")
    fix.add_argument("--origin", help="题源（题干前印的出处，如 2026××中学月考）；写空字符串清掉")
    fix.add_argument("--section", help="章节小节目录（如 第1章 / 1.1 或 第1节 公式法 · 例题）")
    fix.add_argument("--answer")
    fix.add_argument("--analysis")
    fix.add_argument(
        "--link",
        action="append",
        help="参考链接，可重复；URL，或 URL|说明|YYYY-MM-DD|秒点（如270或04:30，可带04:30-05:00区间）",
    )
    fix.add_argument("--clear-links", action="store_true", help="清空本题参考链接")
    fix.add_argument("--force", action="store_true", help="使用者已人工通过的题也改（只在使用者要求时用）")

    bfix = sub.add_parser("batch-fix", parents=[common], help="批量修改多道草稿题（严格跳过已入库题）")
    bfix.add_argument("paper")
    bfix.add_argument("--file", required=True, help="UTF-8 JSON 文件路径（- 表示标准输入）：数组或含 items 的对象")
    bfix.add_argument("--force", action="store_true", help="允许修改人工通过的草稿题（仍严格拒绝已入库题）")

    figures = sub.add_parser(
        "figures", parents=[common], help="处理配图与配图版式（尺寸/排法/对齐/锚点/同行/编号/批量）"
    )
    figures.add_argument("paper")
    figures.add_argument(
        "card",
        nargs="*",
        help="题号；配合 --none 可一次传多个（如 16 8 10 13 17 18）批量确认无图，其余配图动作一次一个题号",
    )
    group = figures.add_mutually_exclusive_group(required=False)
    group.add_argument("--use", action="append", help="用候选图：1 或 1:stem、2:A（编号见 show 的候选图编号截图）")
    group.add_argument("--keep", action="store_true", help="保留现在的配图")
    group.add_argument("--none", action="store_true", help="确认这道题没有配图")
    group.add_argument(
        "--replace-figure",
        action="append",
        metavar="序号=图片",
        help="用本地图片（如清稿图）替换第 N 张配图，保留原图注/版式；已入库题会生成新版本（写入后立即生效）；可重复传多个（如 --replace-figure 1=A.png --replace-figure 2=B.png）",
    )
    group.add_argument(
        "--add-figure",
        action="append",
        metavar="位置=图片",
        help="把本地图片作为新配图加到 stem 或 A–E 选项（如 A=清稿.png）",
    )
    figures.add_argument(
        "--caption", action="append", help="设置图下小字（可选）：1=甲图（--keep 时写第几张图）；写 1= 清空"
    )
    figures.add_argument("--width", action="append", help="配图宽度（mm 或栏宽百分比）：1=62mm,2=40%%")
    figures.add_argument("--mode", action="append", help="配图排法：1=wrap,2=block,3=float（或 left/right/auto）")
    figures.add_argument("--align", action="append", help="配图对齐/环绕侧：1=right,2=center（wrap 仅支持 left/right）")
    figures.add_argument(
        "--after", action="append", help='题干文本锚点：1="求 △AOB 的面积。"（命中失败报错并返回候选）'
    )
    figures.add_argument("--row", action="append", help="并列同行分组：1=r1,2=r1")
    figures.add_argument("--number", action="append", help="图题编号：1=图3（配合题干「如图 3」）")
    figures.add_argument(
        "--span-columns", action="append", help="A3 双栏跨栏开关：1=true（仅 block 支持，wrap 跨栏将报错）"
    )
    figures.add_argument(
        "--paper-size", choices=["a4", "a3"], default="a4", help="用于解析百分比宽度与校验跨栏的纸张规格"
    )
    figures.add_argument("--columns", type=int, choices=[1, 2], help="栏数（a4 默认 1，a3 默认 2）")
    figures.add_argument("--seal-line", action="store_true", help="是否含密封线（影响百分比栏宽折算）")
    figures.add_argument("--from-file", help="整卷批量配图排版 JSON 文件（- 表示标准输入）；支持 layout undo 整批回滚")
    figures.add_argument("--force", action="store_true")

    fig_export = sub.add_parser(
        "figures-export",
        aliases=["figures_export"],
        parents=[common],
        help="批量导出一个题库文件夹（或一道入库题）的配图，生成 manifest.json 供外部 Agent 批处理",
    )
    fig_export_scope = fig_export.add_mutually_exclusive_group(required=True)
    fig_export_scope.add_argument(
        "--folder", help="题库文件夹名称、ID 或 “上级文件夹/子文件夹” 路径，或 paper:<id>/book:<id>"
    )
    fig_export_scope.add_argument("--question", help="单道入库题：Q-xxxxxxxx、UUID 或定位文本")
    fig_export.add_argument("--out", help="导出目录（默认：当前目录下 题有据配图批处理/<范围>-<时间>/）")

    fig_apply = sub.add_parser(
        "figures-apply",
        aliases=["figures_apply"],
        parents=[common],
        help="把处理后的配图批量回填到题库（默认只预览；--apply 才生成新版本并替换）",
    )
    fig_apply.add_argument("--manifest", required=True, help="figures-export 生成的 manifest.json 路径")
    fig_apply.add_argument("--dir", dest="from_dir", help="处理后的图片目录（默认：清单同级的 清稿/）")
    fig_apply.add_argument(
        "--only", action="append", metavar="编号", help="只处理指定配图标号（如 Q-xxxxxxxx-1）或题目编号，可传多次"
    )
    fig_apply.add_argument("--apply", action="store_true", help="真正写入题库（会生成题目新版本并保留旧版本）")
    fig_apply.add_argument("--dry-run", action="store_true", help="明确只预览不写入（默认即预览，不可与 --apply 同用）")

    fig_layout = sub.add_parser(
        "figure-layout",
        aliases=["figure_layout"],
        parents=[common],
        help="只读查看一道题当前每张配图的版式（宽/排法/对齐/锚点/同行/编号/图注）",
    )
    fig_layout.add_argument("paper")
    fig_layout.add_argument("card")

    layout_chk = sub.add_parser(
        "layout-check",
        aliases=["layout_check"],
        parents=[common],
        help="配图排版自检：检查环绕降级、栏宽占比、剩余文字宽度、跨页风险与 A3 双栏冲突并给出建议",
    )
    layout_chk.add_argument("paper")
    layout_chk.add_argument("--cards", help="可选题号列表，逗号分隔，例如 1,2,3")
    layout_chk.add_argument("--paper", dest="paper_size", choices=["a4", "a3"], default="a4", help="纸张规格：a4 或 a3")
    layout_chk.add_argument("--columns", type=int, choices=[1, 2], help="栏数：1 或 2（a4 默认 1，a3 默认 2）")
    layout_chk.add_argument("--seal-line", action="store_true", help="是否按含密封线栏宽检测")

    approve = sub.add_parser("approve", parents=[common], help="对照原卷无误后打勾（记为 AI 通过）")
    approve.add_argument("paper")
    approve.add_argument("cards", nargs="*")
    approve.add_argument("--green", action="store_true", help="一起通过已逐题对照原卷核对的绿卡")
    approve.add_argument("--text-only", action="store_true", help="只批量通过纯文字直切题（助手切题并直接录入文字）")
    approve.add_argument("--apply", action="store_true", help="配合 --text-only：真正通过并入库；默认只预览")
    approve.add_argument(
        "--dry-run", action="store_true", help="配合 --text-only：明确只预览不写入（默认即预览，不可与 --apply 同用）"
    )

    unapprove = sub.add_parser("unapprove", parents=[common], help="撤销 AI 打的勾")
    unapprove.add_argument("paper")
    unapprove.add_argument("card")

    reread = sub.add_parser("reread", parents=[common], help="让读题模型重读一道题")
    reread.add_argument("paper")
    reread.add_argument("card")
    reread.add_argument("--force", action="store_true")

    publish = sub.add_parser("publish", parents=[common], help="把通过的题入库")
    publish.add_argument("paper")

    library = sub.add_parser("library", parents=[common], help="在正式题库里搜题")
    library.add_argument("keywords", nargs="*")
    library.add_argument("--paper")
    library.add_argument(
        "--folder", help="按题库文件夹筛选（文件夹名称、ID 或 “上级文件夹/子文件夹” 路径，或 paper:<id>/book:<id>）"
    )
    library.add_argument("--type", choices=list(TYPES))
    library.add_argument("--review", choices=["human", "ai"])
    library.add_argument("--answer", choices=["yes", "no"], help="yes 只要有答案的，no 只要原卷没答案的")
    library.add_argument("--tag", help="知识点标签（设置里打开“知识点标签”后才有）")
    library.add_argument("--sort", choices=["recent", "source", "number", "display"], help="排序方式")
    library.add_argument("--offset", type=int, default=0, help="分页偏移量")
    library.add_argument("--exclude-used-days", type=int, help="排除最近 N 天内已组卷使用过的题目")
    library.add_argument("--has-analysis", action="store_true", help="只要包含参考答案或解析的题目")
    library.add_argument("--untagged", action="store_true", help="只要尚未贴知识点标签的题目")
    library.add_argument("--limit", type=int, default=20)
    edit_lib = sub.add_parser(
        "edit-library", parents=[common], help="直接编辑已入库题目（题面/选项/题型/配图/原卷范围/答案解析），生成新版本"
    )
    edit_lib.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")
    edit_lib.add_argument("--file", help="UTF-8 JSON 补丁：可含 stem/options/question_type/body_mode/figures/regions/answer/analysis")
    edit_lib.add_argument("--stem", help="新题干；公式用 $...$ 包住的 LaTeX")
    edit_lib.add_argument("--stem-file", help="从 UTF-8 文件读取新题干")
    edit_lib.add_argument("--option", action="append", help="修改选项：A=内容；A= 表示清空")
    edit_lib.add_argument("--type", choices=list(TYPES), help="新题型")
    edit_lib.add_argument("--body-mode", choices=["text", "source_image"], help="text 文字题 / source_image 原图题")
    edit_lib.add_argument("--answer", help="新参考答案（写入版本化解析层）")
    edit_lib.add_argument("--answer-file", help="从 UTF-8 文件读取参考答案")
    edit_lib.add_argument("--analysis", help="新解析（写入版本化解析层）")
    edit_lib.add_argument("--analysis-file", help="从 UTF-8 文件读取解析")
    edit_lib.add_argument("--dry-run", action="store_true", help="只校验并展示合并后的内容，不写入")
    trash_p = sub.add_parser("library-trash", parents=[common], help="查看题库回收站（已下架题目与归档资料）")
    trash_p.add_argument("--summary", action="store_true", help="只返回计数")
    withdraw_p = sub.add_parser("withdraw", parents=[common], help="把题目从题库撤回（移入回收站）")
    withdraw_p.add_argument("refs", nargs="+", help="题目 UUID 或 Q-xxxxxxxx 短码")
    restore_p = sub.add_parser("restore", parents=[common], help="从回收站恢复已撤回的题目")
    restore_p.add_argument("refs", nargs="+", help="题目 UUID 或 Q-xxxxxxxx 短码")
    purge_p = sub.add_parser("purge", parents=[common], help="永久删除回收站里的题目（不可恢复，须加 --confirm）")
    purge_p.add_argument("refs", nargs="+", help="题目 UUID 或 Q-xxxxxxxx 短码")
    purge_p.add_argument("--confirm", action="store_true", help="确认永久删除")
    stats_p = sub.add_parser("stats", parents=[common], help="只读统计全库或指定试卷的题型、审核、答案与 OneNote 全景")
    stats_p.add_argument("--paper", help="可选：只统计某一份试卷或教材")
    locate = sub.add_parser(
        "locate", parents=[common], help="通过题目身份证短码（如 Q-xxxxxxxx）、UUID 或定位文本秒查一道题"
    )
    locate.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或整段复制的定位文本")
    detail_p = sub.add_parser(
        "detail", parents=[common], help="读取单题完整版本历史、多源证据、已保存答案解析与本机原图"
    )
    detail_p.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")
    links_p = sub.add_parser("links", parents=[common], help="查看或设置已入库题的参考链接（不改题面，不生成新版本）")
    links_p.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")
    links_p.add_argument(
        "--link",
        action="append",
        help="参考链接，可写多次；URL，或 URL|说明|YYYY-MM-DD|秒点（如270或04:30，可带04:30-05:00区间）",
    )
    links_p.add_argument("--clear", action="store_true", help="清空本题全部参考链接")
    annotate_p = sub.add_parser(
        "annotate", parents=[common], help="查看或设置已入库题的名称与备注（不改题面，不生成新版本）"
    )
    annotate_p.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")
    annotate_p.add_argument("--name", help="题目名称（最多 80 字）")
    annotate_p.add_argument("--note", help="备注（最多 4000 字）")
    annotate_p.add_argument("--clear-name", action="store_true", help="清空题目名称")
    annotate_p.add_argument("--clear-note", action="store_true", help="清空备注")
    annotations_p = sub.add_parser(
        "annotations", parents=[common], help="导出/导入题卡名称、备注与参考链接（轻量 JSON）"
    )
    annotations_sub = annotations_p.add_subparsers(dest="annotations_command", metavar="动作")
    a_export = annotations_sub.add_parser("export", parents=[common], help="把注释导出成 JSON 文件")
    a_export.add_argument("file", help="导出的 UTF-8 JSON 文件路径")
    a_import = annotations_sub.add_parser("import", parents=[common], help="从 JSON 文件导入注释")
    a_import.add_argument("file", help="要导入的 UTF-8 JSON 文件路径")
    a_import.add_argument("--overwrite", action="store_true", help="覆盖已有名称/备注（默认只补空）")
    a_import.add_argument("--dry-run", action="store_true", help="只预览会改哪些题，不写库")
    clear_p = sub.add_parser(
        "clear-ai-answers", parents=[common], help="批量清除已入库题的 AI 参考答案（默认预览，--apply 清除，可撤销）"
    )
    clear_p.add_argument("questions", nargs="*", help="题目编号（Q-xxxxxxxx 或 UUID），可多个")
    clear_p.add_argument("--paper", help="按整份试卷清除")
    clear_p.add_argument("--group-id", type=int, help="按题组编号清除")
    clear_p.add_argument("--all", action="store_true", help="清除全库（先 --dry-run 看清数量）")
    clear_p.add_argument("--apply", action="store_true", help="真正清除；默认只预览")
    clear_p.add_argument("--dry-run", action="store_true", help="明确只预览不清除（默认即预览，不可与 --apply 同用）")
    clear_p.add_argument("--undo", metavar="批次", help="按批次号撤销一次清除")
    relation = sub.add_parser("relation", parents=[common], help="添加、移除或查看问题脉络")
    relation.add_argument("action", choices=["add", "remove", "tree", "import"])
    relation.add_argument("parent_id", help="题目编号，import 时填写 JSON 文件路径")
    relation.add_argument("child_id", nargs="?")
    relation.add_argument(
        "--type", dest="relation_type", choices=["guiding", "subproblem", "variant", "prerequisite"], default="guiding"
    )
    relation.add_argument("--order", dest="sort_order", type=int, default=0)
    relation.add_argument("--note", default="")

    regroup_p = sub.add_parser("regroup", parents=[common], help="把已入库题目挪到另一题组（保留审核状态，可撤销）")
    regroup_p.add_argument("refs", nargs="*", help="题目编号（Q-xxxxxxxx 或 UUID），可多个")
    regroup_p.add_argument("--group-id", type=int, help="目标题组编号（须属于同一份资料）")
    regroup_p.add_argument("--group-title", help="目标题组标题（找不到就在该资料里新建）")
    regroup_p.add_argument("--dry-run", action="store_true", help="只预览会改哪些题，不写库")
    regroup_p.add_argument("--undo", metavar="批次", help="按批次号撤销一次改组")
    tags_p = sub.add_parser("tags", parents=[common], help="只读查看当前用户的知识点与方法标签目录")
    tags_p.add_argument("--kind", choices=["knowledge", "method"], help="筛选知识点或方法标签")
    usage_p = sub.add_parser("usage", parents=[common], help="只读查看近期组卷出题记录（防撞车）")
    usage_p.add_argument("--limit", type=int, default=20)
    drafts_p = sub.add_parser("drafts", parents=[common], help="查看、创建或更新组卷草稿（不提供删除草稿命令）")
    drafts_sub = drafts_p.add_subparsers(dest="drafts_command", metavar="动作")
    drafts_sub.add_parser("list", parents=[common], help="列出已保存的组卷草稿")
    d_show = drafts_sub.add_parser("show", parents=[common], help="查看指定组卷草稿详情")
    d_show.add_argument("draft_id")
    d_create = drafts_sub.add_parser("create", parents=[common], help="新建一份组卷草稿")
    d_create.add_argument("--title", help="试卷草稿标题")
    d_create.add_argument("--questions", nargs="+", help="入库题目短码或 UUID 列表")
    d_create.add_argument("--paper-spec", choices=["a4", "a3_2col"], help="纸张版式")
    d_create.add_argument("--document", choices=["questions", "answers", "combined"], help="输出卷种")
    d_create.add_argument("--scoring", dest="scoring", action="store_true", default=None, help="开启分节赋分")
    d_create.add_argument("--no-scoring", dest="scoring", action="store_false", help="关闭分节赋分")
    d_create.add_argument("--file", help="从自定义 JSON 文件读取完整草稿载荷")
    d_update = drafts_sub.add_parser("update", parents=[common], help="更新已有组卷草稿")
    d_update.add_argument("draft_id")
    d_update.add_argument("--title", help="新标题")
    d_update.add_argument("--questions", nargs="+", help="新的入库题目短码或 UUID 列表")
    d_update.add_argument("--paper-spec", choices=["a4", "a3_2col"], help="纸张版式")
    d_update.add_argument("--document", choices=["questions", "answers", "combined"], help="输出卷种")
    d_update.add_argument("--scoring", dest="scoring", action="store_true", default=None, help="开启分节赋分")
    d_update.add_argument("--no-scoring", dest="scoring", action="store_false", help="关闭分节赋分")
    export_p = sub.add_parser(
        "export", parents=[common], help="把组卷草稿或指定题目导出为 PDF / Word（服务端自动排版公式，不需要打开预览）"
    )
    export_scope = export_p.add_mutually_exclusive_group(required=True)
    export_scope.add_argument("--draft", help="组卷草稿完整编号（用 drafts list 查看）")
    export_scope.add_argument(
        "--questions",
        "--ids",
        dest="questions",
        nargs="+",
        help="入库题目短码（Q-xxxxxxxx）或 UUID 列表（按此顺序组卷）",
    )
    export_p.add_argument(
        "--formats",
        "--format",
        dest="formats",
        nargs="+",
        default=None,
        metavar="FMT",
        help="pdf、docx、split（题目卷+答案卷 ZIP）或 all；可写多个或逗号分隔（默认 pdf）",
    )
    export_p.add_argument("--out", help="输出目录；只有一种格式时也可直接给文件路径（如 D:\\试卷\\练习.pdf）")
    export_p.add_argument("--title", help="覆盖试卷标题（默认沿用草稿标题）")
    export_p.add_argument(
        "--print-options", dest="print_options_file", metavar="JSON", help="排版设置 JSON 文件（完整 print_options）"
    )
    export_p.add_argument("--paper-spec", choices=["a4", "a3_2col"], help="纸张版式")
    export_p.add_argument("--document", choices=["questions", "answers", "combined"], help="题目卷 / 答案解析卷 / 合卷")
    export_p.add_argument("--answer-layout", choices=["inline", "appendix"], help="答案位置：紧跟题目或统一附后")
    export_p.add_argument(
        "--option-layout", choices=["auto", "single_row", "four", "two", "vertical", "tab"], help="选择题选项排版"
    )
    export_p.add_argument("--group-mode", choices=["by_type", "basket_order", "handout_tree"], help="大题组织方式")
    export_p.add_argument("--font-size", type=int, choices=[12, 14, 16], help="正文字号")
    export_p.add_argument("--answer-space", metavar="MM|auto", help="解答题答题留白毫米数（可填 0）或 auto")
    export_p.add_argument("--origin", dest="origin", action="store_true", default=None, help="题目前印题源")
    export_p.add_argument("--no-origin", dest="origin", action="store_false", help="不印题源")
    export_p.add_argument(
        "--student-info", dest="student_info", action="store_true", default=None, help="印姓名/班级栏"
    )
    export_p.add_argument("--no-student-info", dest="student_info", action="store_false", help="不印姓名/班级栏")
    export_p.add_argument("--scoring", dest="scoring", action="store_true", default=None, help="开启赋分")
    export_p.add_argument("--no-scoring", dest="scoring", action="store_false", help="关闭赋分")
    dedup_p = sub.add_parser("dedup", parents=[common], help="只读扫描潜在重题簇与变式建议（不自动合并删除）")
    dedup_sub = dedup_p.add_subparsers(dest="dedup_command", required=True, metavar="动作")
    dedup_sub.add_parser("scan", parents=[common], help="执行全库相似度扫描")
    var_p = sub.add_parser("variants", parents=[common], help="绑定或解除可互换变式题组（可互逆还原）")
    var_sub = var_p.add_subparsers(dest="variants_command", required=True, metavar="动作")
    v_bind = var_sub.add_parser("bind", parents=[common], help="将 2 道及以上题目绑定为变式题组")
    v_bind.add_argument("questions", nargs="+", help="Q-xxxxxxxx 短码或 UUID")
    v_unbind = var_sub.add_parser("unbind", parents=[common], help="解除一道题的变式题组绑定")
    v_unbind.add_argument("question", help="Q-xxxxxxxx 短码或 UUID")
    on_p = sub.add_parser(
        "onenote", parents=[common], help="读取或跳转与题目关联的 OneNote 笔记（严格只读内容，不删改已有笔记）"
    )
    on_sub = on_p.add_subparsers(dest="onenote_command", required=True, metavar="动作")
    on_list = on_sub.add_parser("list", parents=[common], help="列出已关联 OneNote 笔记的正式题目")
    on_list.add_argument("--paper", help="按试卷/教材编号、latest 或名称片段筛选")
    on_list.add_argument("--q", help="按题干或笔记标题关键词过滤")
    on_list.add_argument("--days", type=int, help="只看最近 N 天在 OneNote 处理过的题目（1–3650）")
    on_list.add_argument("--limit", type=int, default=50, help="最多返回几条（1–100）")
    on_read = on_sub.add_parser("read", parents=[common], help="只读读取指定题目关联 OneNote 页面的文字与手写墨迹截图")
    on_read.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")
    on_read.add_argument("--page-id", help="可选，指定本题下某一练习页的 OneNote page_id")
    on_read.add_argument("--no-images", action="store_true", help="只提取笔记文字，不渲染手写步骤图")
    on_read.add_argument("--max-pages", type=int, default=3, help="最多导出前几页手写图（1–5，默认 3）")
    on_open = on_sub.add_parser("open", parents=[common], help="唤起桌面版 OneNote 并跳转到本题笔记页")
    on_open.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")
    on_create = on_sub.add_parser("create", parents=[common], help="为尚未关联笔记的题目新建 OneNote 答题页并绑定")
    on_create.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")

    feature_parser = sub.add_parser("features", parents=[common], help="查看或明确启用/关闭标签与参考答案（默认关闭）")
    feature_parser.add_argument("--enable", nargs="+", choices=ENRICH_FEATURES, help="按用户明确生成需求启用")
    feature_parser.add_argument("--disable", nargs="+", choices=ENRICH_FEATURES)
    enrich = sub.add_parser("enrich", help="当前助手自己补标签/参考答案，再写回本机题库；不需要豆包API")
    enrichment = enrich.add_subparsers(dest="enrich_command", required=True, metavar="步骤")
    tasks = enrichment.add_parser("tasks", parents=[common], help="只读查看待助手任务")
    tasks.add_argument("--ids", nargs="+", help="指定完整入库题 UUID（最多500个）")
    tasks.add_argument("--limit", type=int, default=50)
    auto = enrichment.add_parser("auto", parents=[common], help="查看或明确设置新题入库后自动排队（默认关闭）")
    auto.add_argument("--tags", choices=["on", "off"])
    auto.add_argument("--answer", choices=["on", "off"])
    prepare = enrichment.add_parser("prepare", parents=[common], help="领取题面、图片、目录、prompt和任务指纹")
    prepare.add_argument("publication_id", help="入库题 UUID")
    prepare.add_argument("--job-id", help="只领取此明确任务，不替代已取消/完成任务")
    prepare.add_argument("--kinds", nargs="+", choices=ENRICH_KINDS, default=list(ENRICH_KINDS))
    prepare.add_argument("--out", help="原卷截图与配图保存目录（默认新建临时目录）")
    prepare.add_argument("--no-images", action="store_true", help="只返回本机图片URL，不下载图片")
    submit = enrichment.add_parser("submit", parents=[common], help="提交一种已完成的任务，仅写AI附加内容")
    submit.add_argument("job_id", help="prepare 返回的任务 UUID")
    submit.add_argument("--fingerprint", required=True, help="原样使用该任务的 fingerprint")
    result_source = submit.add_mutually_exclusive_group(required=True)
    result_source.add_argument(
        "--result-file", help='UTF-8 JSON：{"tags":["目录标签"]} 或 {"answer":"答案","analysis":"解析"}'
    )
    result_source.add_argument("--tags", nargs="+", help="目录中的1–3个标签，不与答案混交")
    result_source.add_argument("--answer", help="参考答案；有公式时建议使用文件")
    result_source.add_argument("--answer-file", help="UTF-8参考答案文件")
    analysis_source = submit.add_mutually_exclusive_group()
    analysis_source.add_argument("--analysis", help="可选参考解析")
    analysis_source.add_argument("--analysis-file", help="UTF-8参考解析文件")

    mcp_parser = sub.add_parser("mcp", parents=[common], help="作为 MCP 服务器运行（stdio），给支持 MCP 的 AI 用")
    mcp_parser.add_argument(
        "--profile",
        choices=list(MCP_PROFILES),
        default=None,
        help="工具集档位：core（默认，高频核心工具）或 full（全部工具）；也可用环境变量 TIYOUJU_MCP_PROFILE 指定",
    )

    claim = sub.add_parser("claim", parents=[common], help="领一批助手活；助手没了活会自己回到池子里")
    claim.add_argument("--limit", type=int, default=10, help="一次领几道（最多 50）")
    claim.add_argument("--kinds", nargs="+", choices=ENRICH_KINDS, default=list(ENRICH_KINDS))
    claim.add_argument("--ids", nargs="+", help="只领这些入库题 UUID（最多500个）")
    release = sub.add_parser("release", parents=[common], help="把没干完的助手活交回池子")
    release.add_argument("--job-id", action="append", help="要交回的任务 UUID（可多次）")
    propose = sub.add_parser(
        "propose",
        parents=[common],
        help="交一份单题题面勘误提案（可选流程，不直接改题；处理后用 workbench --accept/--reject；批量导标准答案请用 solutions import）",
    )
    propose.add_argument("publication_id", help="入库题 UUID")
    propose.add_argument("--stem", help="新题干；公式用 $...$ 包住的 LaTeX")
    propose.add_argument("--stem-file", help="从文件读新题干")
    propose.add_argument("--option", action="append", help="要改的选项：A=内容")
    propose.add_argument("--type", choices=list(TYPES), help="要改的题型")
    propose.add_argument("--answer", help="要改的参考答案")
    propose.add_argument("--analysis", help="要改的参考解析")
    propose.add_argument("--origin", help="要改的题源")
    wb = sub.add_parser("workbench", parents=[common], help="读待处理提案，或采纳/拒绝单条与批量提案（含题面改动）")
    wb.add_argument("--limit", type=int, default=50, help="返回待核对提案条数上限（1–200，不影响真实总数统计）")
    wb.add_argument("--from-agent", help="按来源助手名称过滤（如 海鸥）")
    wb.add_argument(
        "--scope", choices=["all", "solution_only", "face"], default="all", help="筛选类型：all / solution_only / face"
    )
    wb.add_argument("--accept", dest="accept_ids", action="append", metavar="PROPOSAL_ID", help="采纳一条提案（可多次）")
    wb.add_argument("--reject", dest="reject_ids", action="append", metavar="PROPOSAL_ID", help="拒绝一条提案（可多次）")
    wb.add_argument("--accept-all", action="store_true", help="批量采纳匹配的待核对提案（含题面改动）")
    wb.add_argument("--reject-all", action="store_true", help="批量拒绝匹配的待核对提案")
    wb.add_argument("--clear", action="store_true", help="同 --reject-all：批量拒绝并清空匹配的待核对提案")
    wb.add_argument("--images", action="store_true", help="读取时附带每条提案对应的题目原图与配图路径")
    wb.add_argument("--no-publish", action="store_true", help="采纳题面提案时仅改源题卡草稿，不直接发布新版本")
    wb.add_argument("--dry-run", action="store_true", help="只预览将处理的提案，不写入")
    wb.add_argument("--reason", help="拒绝理由/批量处理备注")
    sf = sub.add_parser("stage-figure", parents=[common], help="暂存清稿图供老师并排对照（采纳前不改动原图）")
    sf.add_argument("--file", required=True, help="暂存清稿图文件路径")
    sf.add_argument("--question-id", type=int, help="草稿题卡 ID")
    sf.add_argument("--publication-id", help="已入库题目 UUID")
    sf.add_argument("--action", choices=["replace", "add"], default="replace", help="replace 或 add")
    sf.add_argument("--figure-index", type=int, help="replace 模式的配图序号（1 起）")
    sf.add_argument("--slot", default="stem", help="add 模式的槽位（stem 或 A–E）")
    sf.add_argument("--caption", help="可选图题")
    sf.add_argument("--note", help="可选说明")
    sf.add_argument("--source-asset", help="可选原图标识")
    ho = sub.add_parser("handoff", parents=[common], help="查看资料级交接单（待审草稿、存疑项、暂存清稿图与提案汇总）")
    ho.add_argument("--paper-id", required=True, help="资料/试卷 UUID")
    sol_p = sub.add_parser(
        "solutions", parents=[common], help="批量导入标准答案解析（直写版本化解析层，保护人工解析且支持整批撤销）"
    )
    sol_sub = sol_p.add_subparsers(dest="solutions_command", metavar="动作")
    sol_imp = sol_sub.add_parser("import", parents=[common], help="从 UTF-8 JSON 文件批量写入标准答案与解析")
    sol_imp.add_argument(
        "--file",
        required=True,
        help='UTF-8 JSON 文件路径（支持 {"items": [...]}、[...] 或 {题目ID: {answer, analysis}}）',
    )
    sol_imp.add_argument("--overwrite", action="store_true", help="允许覆盖该题已有的保存解析（默认跳过已有解析）")
    sol_imp.add_argument("--dry-run", action="store_true", help="只做校验与预览统计，不写任何数据")
    sol_imp.add_argument("--note", help="本次导入批次说明（最多 200 字）")
    sol_batches = sol_sub.add_parser("batches", parents=[common], help="查看最近的批量解析导入批次")
    sol_batches.add_argument("--limit", type=int, default=20, help="显示最近几批（1–50）")
    sol_undo = sol_sub.add_parser("undo", parents=[common], help="整批撤销一次批量解析导入（保留后续人工编辑）")
    sol_undo.add_argument("--batch-id", help="指定要撤销的批次 UUID（省略则撤销最近一次）")
    sub.add_parser("whereami", parents=[common], help="老师此刻在哪、我刚提的有没有被否决")
    ui = sub.add_parser("ui", parents=[common], help="看软件当前界面（只读）：snapshot / history / wait / status")
    ui.add_argument(
        "ui_command",
        nargs="?",
        choices=["snapshot", "history", "wait", "status"],
        default="snapshot",
        help="snapshot 看当前界面（默认）；history 看最近操作/报错；wait 等界面变化；status 看有哪些页面",
    )
    ui.add_argument("--full", action="store_true", help="snapshot：连正文一起看（默认只看结构、按钮和状态）")
    ui.add_argument("--focus", metavar="REF", help="snapshot：只看某个 ref 所在的这一块")
    ui.add_argument("--wait", type=float, default=0, dest="wait_seconds", help="snapshot：等页面刷新最多几秒（0–3）")
    ui.add_argument("--since", type=int, default=0, help="wait：从哪个快照编号之后开始等")
    ui.add_argument("--timeout", type=float, default=20, help="wait：最多等多少秒（默认 20，上限 25）")
    ui.add_argument("--limit", type=int, default=30, help="history：返回多少条（默认 30）")
    ui.add_argument("--tab", help="指定标签页；默认最近活跃的窗口页面")
    backup = sub.add_parser("backup", parents=[common], help="备份题库（支持在线打包并指定导出目录）")
    backup.add_argument("--dest", metavar="DIR", help="备份包保存到的文件夹（如外部移动硬盘或网盘路径）")
    backup.add_argument(
        "--paper", dest="papers", action="append", metavar="PAPER_ID", help="只打包指定的试卷或书籍 UUID（可多次指定）"
    )
    backup.add_argument(
        "--folder",
        dest="folders",
        action="append",
        metavar="FOLDER",
        help="只打包指定的目录文件夹 UUID 或名称（可多次指定）",
    )

    folders = sub.add_parser(
        "folders", parents=[common], help="查看并整理软件内的文件夹、教材章节目录与个人标签分组（直接生效且可撤销）"
    )
    folders_sub = folders.add_subparsers(dest="folders_command", metavar="动作")
    folders_sub.add_parser(
        "list", parents=[common], help="查看全部文件夹树（我的文件夹、试卷、教材章节、智能夹、个人分组）"
    )
    folders_sub.add_parser("tree", parents=[common], help="同 list")
    f_create = folders_sub.add_parser("create", parents=[common], help="新建文件夹或子文件夹（最多 8 层）")
    f_create.add_argument("name", help="文件夹名称")
    f_create.add_argument(
        "--parent", help="父级节点 ID（省略则为根目录；也可传 group:papers / group:books / paper:<id> / book:<id>）"
    )
    f_create.add_argument("--questions", nargs="+", help="顺便放入的入库题目 UUID 或 Q-xxxxxxxx 短码")
    f_create.add_argument("--sort-order", type=int, help="可选手动排序权重")
    f_rename = folders_sub.add_parser("rename", parents=[common], help="重命名我的文件夹")
    f_rename.add_argument("folder", help="文件夹 ID 或名称")
    f_rename.add_argument("name", help="新名称")
    f_move = folders_sub.add_parser("move", parents=[common], help="移动我的文件夹或资料（paper:<id> / book:<id>）层级")
    f_move.add_argument("folder", help="文件夹 ID/名称，或 paper:<id> / book:<id>")
    f_move.add_argument("--parent", help="新父级 ID；省略移到文件夹根，资料传 default 恢复默认分组")
    f_move.add_argument("--sort-order", type=int, help="可选手动排序权重")
    f_delete = folders_sub.add_parser(
        "delete", parents=[common], help="删除我的文件夹（含子文件夹，不删正式题，可撤销）"
    )
    f_delete.add_argument("folder", help="文件夹 ID 或名称")
    f_merge = folders_sub.add_parser(
        "merge", parents=[common], help="并集 ∪：把来源文件夹并入目标文件夹（保留目标名称与位置，题目去重，可撤销）"
    )
    f_merge.add_argument("source", help="要并入的来源文件夹 ID 或名称")
    f_merge.add_argument("--into", required=True, dest="target", help="目标文件夹 ID 或名称")
    f_merge.add_argument("--name", help="可选：合并后的目标文件夹新名称")
    f_intersect = folders_sub.add_parser(
        "intersect", parents=[common], help="交集 ∩：新建包含两个文件夹共同题目的同级文件夹（不改原文件夹，可撤销）"
    )
    f_intersect.add_argument("source", help="来源文件夹 ID 或名称")
    f_intersect.add_argument("target", help="目标文件夹 ID 或名称")
    f_intersect.add_argument("--name", help="可选：交集文件夹名称（默认「来源 ∩ 目标」）")
    f_doc_delete = folders_sub.add_parser(
        "delete-doc",
        aliases=["archive-doc"],
        parents=[common],
        help="删除试卷/教材资料文件夹（默认只删文件夹、题目保留在题库；加 --delete-questions 才把题目移入回收站）",
    )
    f_doc_delete.add_argument("doc", help="资料编号、latest 或名称片段")
    f_doc_delete.add_argument(
        "--delete-questions", action="store_true", help="同时把该资料下已发布题目移入回收站（默认不删题）"
    )
    f_add = folders_sub.add_parser("add", parents=[common], help="将入库题目批量放入文件夹")
    f_add.add_argument("target", help="目标文件夹 ID/名称，或 paper:<id> / book:<id>")
    f_add.add_argument("questions", nargs="+", help="入库题目 UUID 或 Q-xxxxxxxx 短码")
    f_remove = folders_sub.add_parser("remove", parents=[common], help="从文件夹批量移出题目")
    f_remove.add_argument("target", help="目标文件夹 ID/名称，或 paper:<id> / book:<id>")
    f_remove.add_argument("questions", nargs="+", help="入库题目 UUID 或 Q-xxxxxxxx 短码")
    f_sort = folders_sub.add_parser("sort", parents=[common], help="设置文件夹排序方式")
    f_sort.add_argument("target", help="节点 ID（如 global、section:folders、group:books、book:<id>、userfolder:<id>）")
    f_sort.add_argument(
        "mode", choices=list(SORT_MODES), help="time_desc / time_asc / name / count_desc / manual / default"
    )
    f_reorder = folders_sub.add_parser("reorder", parents=[common], help="手动排定同级子文件夹或资料的先后顺序")
    f_reorder.add_argument("parent", help="父节点 ID（如 section:folders、group:books、book:<id>、文件夹ID）")
    f_reorder.add_argument("children", nargs="+", help="按期望顺序排列的同级子节点 ID 或名称")
    f_reorder.add_argument("--no-manual", action="store_true", help="只更新 sortOrder，不切换为 manual 排序")
    f_reorder.add_argument("--smart", action="store_true", help="对智能文件夹排序")
    f_apply = folders_sub.add_parser(
        "apply-tree", parents=[common], help="整棵树原子提交多级目录与题目归档（可干跑、可单步撤销）"
    )
    f_apply.add_argument("--file", required=True, help="UTF-8 目录树 JSON 文件路径")
    f_apply.add_argument("--root", help="挂载根节点（如 section:folders、book:<id>、文件夹ID）")
    f_apply.add_argument("--mode", choices=["replace", "merge"], help="replace（替换）或 merge（合并保留未提及兄弟）")
    f_apply.add_argument("--no-takeover", action="store_true", help="挂到 book:<id> 时不自动启用自定义目录接管")
    f_apply.add_argument("--no-manual-sort", action="store_true", help="不自动切换为 manual 排序")
    f_apply.add_argument(
        "--sync-sections", action="store_true", help="同步把树路径写入题目的 section 字段（不改题面版本）"
    )
    f_apply.add_argument("--dry-run", action="store_true", help="仅预览变更摘要，不落盘")
    f_ct = folders_sub.add_parser("custom-tree", parents=[common], help="为教材开启/关闭纯数据驱动自定义目录接管")
    f_ct.add_argument("paper", help="教材编号、latest 或名称片段")
    f_ct.add_argument("state", choices=["on", "off"], help="on 启用自定义目录 / off 恢复自动章节")
    f_sec = folders_sub.add_parser(
        "set-section", parents=[common], help="批量整理已入库题目的教材章节/小节目录（可撤销）"
    )
    f_sec.add_argument("--section", help="统一的章节小节名")
    f_sec.add_argument("--map-file", help="UTF-8 JSON 映射文件：{题目ID: 章节名} 或 [{publication_id, section}]")
    f_sec.add_argument("questions", nargs="*", help="入库题目 UUID 或 Q-xxxxxxxx 短码")
    f_paper = folders_sub.add_parser("paper", parents=[common], help="重命名试卷/教材或切换「试卷 ↔ 教材」类型")
    f_paper.add_argument("paper", help="试卷/教材编号、latest 或名称片段")
    f_paper.add_argument("--name", help="新的显示名称")
    f_paper.add_argument("--type", choices=["exam", "book"], help="exam 试卷 / book 教材")
    f_tg = folders_sub.add_parser("tag-group", parents=[common], help="整理标签管理里的个人分组")
    tg_sub = f_tg.add_subparsers(dest="tag_group_command", metavar="分组动作")
    tg_sub.add_parser("list", parents=[common], help="列出个人分组及所含标签")
    tg_create = tg_sub.add_parser("create", parents=[common], help="新建个人分组")
    tg_create.add_argument("name", help="分组名称")
    tg_create.add_argument("--color", help="#RRGGBB 颜色")
    tg_create.add_argument("--tags", nargs="+", help="初始加入的标签 UUID 或精确标签名")
    tg_rename = tg_sub.add_parser("rename", parents=[common], help="重命名个人分组")
    tg_rename.add_argument("group", help="分组 ID 或名称")
    tg_rename.add_argument("name", help="新分组名称")
    tg_del = tg_sub.add_parser("delete", parents=[common], help="删除个人分组（可撤销）")
    tg_del.add_argument("group", help="分组 ID 或名称")
    tg_add = tg_sub.add_parser("add-tags", parents=[common], help="往个人分组添加标签")
    tg_add.add_argument("group", help="分组 ID 或名称")
    tg_add.add_argument("tags", nargs="+", help="标签 UUID 或精确标签名")
    tg_rem = tg_sub.add_parser("remove-tags", parents=[common], help="从个人分组移出标签")
    tg_rem.add_argument("group", help="分组 ID 或名称")
    tg_rem.add_argument("tags", nargs="+", help="标签 UUID 或精确标签名")
    tg_set = tg_sub.add_parser("set-tags", parents=[common], help="覆盖设置个人分组所含标签")
    tg_set.add_argument("group", help="分组 ID 或名称")
    tg_set.add_argument("tags", nargs="*", help="标签 UUID 或精确标签名")
    tg_undo = tg_sub.add_parser("undo", parents=[common], help="撤销个人分组操作")
    tg_undo.add_argument("--operation-id", help="指定操作 ID")
    f_undo = folders_sub.add_parser("undo", parents=[common], help="撤销最近一次文件夹或章节整理操作")
    f_undo.add_argument("--operation-id", help="指定操作 ID")
    return parser


COMMANDS = {
    "capabilities": cmd_capabilities,
    "lan-status": cmd_lan_status,
    "status": cmd_status,
    "config": cmd_config,
    "provider-check": cmd_provider_check,
    "start": cmd_start,
    "papers": cmd_papers,
    "upload": cmd_upload,
    "fast-intake": cmd_fast_intake,
    "wait": cmd_wait,
    "pages": cmd_pages,
    "blocks": cmd_blocks,
    "cut": cmd_cut,
    "layout": cmd_layout,
    "confirm-structure": cmd_confirm_structure,
    "read-cuts": cmd_read_cuts,
    "cards": cmd_cards,
    "show": cmd_show,
    "fix": cmd_fix,
    "batch-fix": cmd_batch_fix,
    "figures": cmd_figures,
    "figures-export": cmd_figures_export,
    "figures_export": cmd_figures_export,
    "figures-apply": cmd_figures_apply,
    "figures_apply": cmd_figures_apply,
    "figure-layout": cmd_figure_layout,
    "figure_layout": cmd_figure_layout,
    "layout-check": cmd_layout_check,
    "layout_check": cmd_layout_check,
    "approve": cmd_approve,
    "unapprove": cmd_unapprove,
    "reread": cmd_reread,
    "publish": cmd_publish,
    "library": cmd_library,
    "edit-library": cmd_edit_library,
    "library-trash": cmd_library_trash,
    "withdraw": cmd_withdraw,
    "restore": cmd_restore,
    "purge": cmd_purge,
    "stats": cmd_stats,
    "locate": cmd_locate,
    "detail": cmd_detail,
    "links": cmd_links,
    "annotate": cmd_annotate,
    "annotations": cmd_annotations,
    "clear-ai-answers": cmd_clear_ai_answers,
    "relation": cmd_relation,
    "regroup": cmd_regroup,
    "tags": cmd_tags,
    "usage": cmd_usage,
    "drafts": cmd_drafts,
    "export": cmd_export,
    "dedup": cmd_dedup,
    "variants": cmd_variants,
    "onenote": cmd_onenote,
    "assistant-setup": cmd_assistant_setup,
    "setup-agents": cmd_setup_agents,
    "mcp-config": cmd_mcp_config,
    "skill-pack": cmd_skill_pack,
    "skill": cmd_skill,
    "features": cmd_features,
    "enrich": cmd_enrich,
    "claim": cmd_claim,
    "release": cmd_release,
    "propose": cmd_propose,
    "workbench": cmd_workbench,
    "stage-figure": cmd_stage_figure,
    "handoff": cmd_handoff,
    "whereami": cmd_whereami,
    "ui": cmd_ui,
    "solutions": cmd_solutions,
    "backup": cmd_backup,
    "folders": cmd_folders,
}
