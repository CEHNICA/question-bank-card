"""助手协同、补全任务、工作台提案、批量解析与 MCP 启动命令注册。"""

from __future__ import annotations

from ..assistant import (
    ENRICH_FEATURES,
    ENRICH_KINDS,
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
    show_handoff,
    show_solutions,
    show_stage_figure,
    show_workbench,
)
from ..core import TYPES
from ..mcp import MCP_PROFILES
from .registry import CommandRegistry


def register(reg: CommandRegistry) -> None:
    common = reg.common

    feature_parser = reg.add("features", cmd_features, help="查看或明确启用/关闭标签与参考答案（默认关闭）")
    feature_parser.add_argument("--enable", nargs="+", choices=ENRICH_FEATURES, help="按用户明确生成需求启用")
    feature_parser.add_argument("--disable", nargs="+", choices=ENRICH_FEATURES)

    enrich = reg.add(
        "enrich", cmd_enrich, use_common=False, help="当前助手自己补标签/参考答案，再写回本机题库；不需要豆包API"
    )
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

    mcp_parser = reg.add("mcp", help="作为 MCP 服务器运行（stdio），给支持 MCP 的 AI 用")
    mcp_parser.add_argument(
        "--profile",
        choices=list(MCP_PROFILES),
        default=None,
        help="工具集档位：core（默认，高频核心工具）或 full（全部工具）；也可用环境变量 TIYOUJU_MCP_PROFILE 指定",
    )

    claim = reg.add("claim", cmd_claim, help="领一批助手活；助手没了活会自己回到池子里")
    claim.add_argument("--limit", type=int, default=10, help="一次领几道（最多 50）")
    claim.add_argument("--kinds", nargs="+", choices=ENRICH_KINDS, default=list(ENRICH_KINDS))
    claim.add_argument("--ids", nargs="+", help="只领这些入库题 UUID（最多500个）")

    release = reg.add("release", cmd_release, help="把没干完的助手活交回池子")
    release.add_argument("--job-id", action="append", help="要交回的任务 UUID（可多次）")

    propose = reg.add(
        "propose",
        cmd_propose,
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

    wb = reg.add(
        "workbench", cmd_workbench, show_workbench, help="读待处理提案，或采纳/拒绝单条与批量提案（含题面改动）"
    )
    wb.add_argument("--limit", type=int, default=50, help="返回待核对提案条数上限（1–200，不影响真实总数统计）")
    wb.add_argument("--from-agent", help="按来源助手名称过滤（如 海鸥）")
    wb.add_argument("--question-id", type=int, help="按源题卡整数 ID 过滤提案")
    wb.add_argument("--publication-id", help="按已入库题目 UUID / 32位hex / Q-短码过滤提案")
    wb.add_argument(
        "--scope", choices=["all", "solution_only", "face"], default="all", help="筛选类型：all / solution_only / face"
    )
    wb.add_argument(
        "--accept", dest="accept_ids", action="append", metavar="PROPOSAL_ID", help="采纳一条提案（可多次）"
    )
    wb.add_argument(
        "--reject", dest="reject_ids", action="append", metavar="PROPOSAL_ID", help="拒绝一条提案（可多次）"
    )
    wb.add_argument("--accept-all", action="store_true", help="批量采纳匹配的待核对提案（含题面改动）")
    wb.add_argument("--reject-all", action="store_true", help="批量拒绝匹配的待核对提案")
    wb.add_argument("--clear", action="store_true", help="同 --reject-all：批量拒绝并清空匹配的待核对提案")
    wb.add_argument("--images", action="store_true", help="读取时附带每条提案对应的题目原图与配图路径")
    wb.add_argument("--no-publish", action="store_true", help="采纳题面提案时仅改源题卡草稿，不直接发布新版本")
    wb.add_argument("--dry-run", action="store_true", help="只预览将处理的提案，不写入")
    wb.add_argument("--reason", help="拒绝理由/批量处理备注")

    sf = reg.add(
        "stage-figure", cmd_stage_figure, show_stage_figure, help="暂存清稿图供老师并排对照（采纳前不改动原图）"
    )
    sf.add_argument("--file", required=True, help="暂存清稿图文件路径")
    sf.add_argument("--question-id", type=int, help="草稿题卡 ID")
    sf.add_argument("--publication-id", help="已入库题目 UUID")
    sf.add_argument("--action", choices=["replace", "add"], default="replace", help="replace 或 add")
    sf.add_argument("--figure-index", type=int, help="replace 模式的配图序号（1 起）")
    sf.add_argument("--slot", default="stem", help="add 模式的槽位（stem 或 A–E）")
    sf.add_argument("--caption", help="可选图题")
    sf.add_argument("--note", help="可选说明")
    sf.add_argument("--source-asset", help="可选原图标识")

    ho = reg.add(
        "handoff", cmd_handoff, show_handoff, help="查看资料级交接单（待审草稿、存疑项、暂存清稿图与提案汇总）"
    )
    ho.add_argument("--paper-id", required=True, help="资料/试卷 UUID")

    sol_p = reg.add(
        "solutions",
        cmd_solutions,
        show_solutions,
        help="批量导入标准答案解析（直写版本化解析层，保护人工解析且支持整批撤销）",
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

    reg.add("whereami", cmd_whereami, help="老师此刻在哪、我刚提的有没有被否决")
