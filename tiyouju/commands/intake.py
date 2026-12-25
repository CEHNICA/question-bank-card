"""录题、切题、题卡核对与审核入库命令注册。"""

from __future__ import annotations

from ..core import FILTERS, TYPES
from ..fast_intake import cmd_fast_intake, show_fast_intake
from ..ingest import (
    cmd_approve,
    cmd_batch_fix,
    cmd_cards,
    cmd_fix,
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
    show_fix,
    show_papers,
    show_publish,
    show_reread,
    show_unapprove,
    show_upload,
    show_wait,
)
from ..scanning import (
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
from .registry import CommandRegistry


def register_intake(reg: CommandRegistry) -> None:
    common = reg.common
    reg.add("papers", cmd_papers, show_papers, help="列出试卷")

    upload = reg.add("upload", cmd_upload, show_upload, help="上传 PDF、Word，或几张照片合成一份")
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

    fast_intake = reg.add(
        "fast-intake",
        cmd_fast_intake,
        show_fast_intake,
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
    fast_intake.add_argument(
        "--timeout", type=int, default=900, help="等待完成的最多秒数，默认 900；超时后再运行可继续等"
    )

    pages_p = reg.add("pages", cmd_pages, show_pages, help="导出原页高清图（可选叠加 0–1000 网格）")
    pages_p.add_argument("paper")
    pages_p.add_argument("--pages", help="页码或范围（从0起，如 0,1 或 0-3）")
    pages_p.add_argument("--grid", action="store_true", help="在返回副本上叠加 0–1000 归一化坐标网格")
    pages_p.add_argument("--out", help="图片存到哪个文件夹（默认临时文件夹）")

    blocks_p = reg.add("blocks", cmd_blocks, show_blocks, help="查看资料的 MinerU / 本地 PDF 版面扫描块及 bbox")
    blocks_p.add_argument("paper")
    blocks_p.add_argument("--pages", help="可选过滤页码（从0起，如 0,1 或 0-5）")

    cut_p = reg.add("cut", cmd_cut, show_cut, help="由助手自主批量切分题卡（支持直录文字跳过OCR或原图双轨）")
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
    cut_p.add_argument("--request-id", help="可选幂等请求 UUID；超时核对后安全重试可复用同一编号")

    layout_p = reg.add("layout", cmd_layout, show_layout, help="调整已切题卡的原卷范围、题号、拆题、合题、补锚点或撤销")
    layout_sub = layout_p.add_subparsers(dest="layout_action", required=True, metavar="布局动作")
    lr = layout_sub.add_parser(
        "regions", parents=[common], help="整表替换一道题的原卷框选范围（会替换全部旧区域，不是追加）"
    )
    lr.add_argument("paper")
    lr.add_argument("card")
    lr.add_argument(
        "--region",
        action="append",
        required=True,
        help="新区域：页码:x0,y0,x1,y1（会替换全部旧区域，多个 --region 表示完整的新列表，不是追加）",
    )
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
    lba = layout_sub.add_parser(
        "backfill-anchors", parents=[common], help="为历史缺失 source_anchor_seq 的题卡补齐原卷阅读顺序锚点"
    )
    lba.add_argument("paper")
    lba.add_argument("--force", action="store_true", help="重算全部题卡锚点（默认只补缺失项）")

    # confirm-structure：题号重启/疑似合订卷卡在 NEEDS_GROUPING 时，确认是同一份资料并继续切题
    cs = reg.add(
        "confirm-structure",
        cmd_confirm_structure,
        show_confirm_structure,
        help="确认题号重启的资料是同一份（重复题号分属不同题组），从等待确认资料结构继续切题",
    )
    cs.add_argument("paper")
    cs.add_argument("--wait", action="store_true", help="确认后等待切题识读完成")
    cs.add_argument("--timeout", type=int, default=1800)

    rc_p = reg.add(
        "read-cuts",
        cmd_read_cuts,
        show_read_cuts,
        help="将已切好但还是原图（source_image）的题卡提交给内置看图模型识读",
    )
    rc_p.add_argument("paper")
    rc_p.add_argument("cards", nargs="*", help="指定题号或 #id（不传则识读全部待识读原图题卡）")
    rc_p.add_argument("--wait", action="store_true", help="提交后等待识读完成")
    rc_p.add_argument("--timeout", type=int, default=1800)

    wait = reg.add("wait", cmd_wait, show_wait, help="等一份试卷读完")
    wait.add_argument("paper")
    wait.add_argument("--timeout", type=int, default=3600)

    cards = reg.add("cards", cmd_cards, show_cards, help="列出题卡和疑点")
    cards.add_argument("paper")
    cards.add_argument(
        "--filter",
        choices=FILTERS,
        default="all",
        help="todo 需逐题核对；green 识读完成未通过；approved；ai；human；all",
    )
    cards.add_argument("--summary", action="store_true", help="只输出状态与疑点类型汇总统计，不逐题列出详细题卡")

    show = reg.add("show", cmd_show, show_card, help="看一道或几道题：文字、疑点，并把原卷截图和配图存成图片")
    show.add_argument("paper")
    show.add_argument("card", nargs="+", help="题号，可一次传多个（如 3 5 12）；多题只取一次试卷详情")
    show.add_argument("--out", help="图片存到哪个文件夹（默认临时文件夹）")
    show.add_argument("--no-images", action="store_true")

    fix = reg.add("fix", cmd_fix, show_fix, help="改字（公式用 $...$ 的 LaTeX）")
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

    bfix = reg.add("batch-fix", cmd_batch_fix, show_batch_fix, help="批量修改多道草稿题（严格跳过已入库题）")
    bfix.add_argument("paper")
    bfix.add_argument("--file", required=True, help="UTF-8 JSON 文件路径（- 表示标准输入）：数组或含 items 的对象")
    bfix.add_argument("--force", action="store_true", help="允许修改人工通过的草稿题（仍严格拒绝已入库题）")


def register_review(reg: CommandRegistry) -> None:
    approve = reg.add("approve", cmd_approve, show_approve, help="对照原卷无误后打勾（记为 AI 通过）")
    approve.add_argument("paper")
    approve.add_argument("cards", nargs="*")
    approve.add_argument("--green", action="store_true", help="一起通过已逐题对照原卷核对的绿卡")
    approve.add_argument("--text-only", action="store_true", help="只批量通过纯文字直切题（助手切题并直接录入文字）")
    approve.add_argument("--apply", action="store_true", help="配合 --text-only：真正通过并入库；默认只预览")
    approve.add_argument(
        "--dry-run", action="store_true", help="配合 --text-only：明确只预览不写入（默认即预览，不可与 --apply 同用）"
    )

    unapprove = reg.add("unapprove", cmd_unapprove, show_unapprove, help="撤销 AI 打的勾")
    unapprove.add_argument("paper")
    unapprove.add_argument("card")

    reread = reg.add("reread", cmd_reread, show_reread, help="让读题模型重读一道题")
    reread.add_argument("paper")
    reread.add_argument("card")
    reread.add_argument("--force", action="store_true")

    publish = reg.add("publish", cmd_publish, show_publish, help="把通过的题入库")
    publish.add_argument("paper")
