"""配图管理、批量清稿回填与排版自检命令注册。"""

from __future__ import annotations

from ..figures_batch import cmd_figures_apply, cmd_figures_export, show_figures_apply, show_figures_export
from ..ingest import (
    cmd_figure_layout,
    cmd_figures,
    cmd_layout_check,
    show_figure_layout,
    show_figures,
    show_layout_check,
)
from .registry import CommandRegistry


def register(reg: CommandRegistry) -> None:
    figures = reg.add(
        "figures", cmd_figures, show_figures, help="处理配图与配图版式（尺寸/排法/对齐/锚点/同行/编号/批量）"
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

    fig_export = reg.add(
        "figures-export",
        cmd_figures_export,
        show_figures_export,
        aliases=["figures_export"],
        help="批量导出一个题库文件夹（或一道入库题）的配图，生成 manifest.json 供外部 Agent 批处理",
    )
    fig_export_scope = fig_export.add_mutually_exclusive_group(required=True)
    fig_export_scope.add_argument(
        "--folder", help="题库文件夹名称、ID 或 “上级文件夹/子文件夹” 路径，或 paper:<id>/book:<id>"
    )
    fig_export_scope.add_argument("--question", help="单道入库题：Q-xxxxxxxx、UUID 或定位文本")
    fig_export.add_argument("--out", help="导出目录（默认：当前目录下 题有据配图批处理/<范围>-<时间>/）")

    fig_apply = reg.add(
        "figures-apply",
        cmd_figures_apply,
        show_figures_apply,
        aliases=["figures_apply"],
        help="把处理后的配图批量回填到题库（默认只预览；--apply 才生成新版本并替换）",
    )
    fig_apply.add_argument("--manifest", required=True, help="figures-export 生成的 manifest.json 路径")
    fig_apply.add_argument("--dir", dest="from_dir", help="处理后的图片目录（默认：清单同级的 清稿/）")
    fig_apply.add_argument(
        "--only", action="append", metavar="编号", help="只处理指定配图标号（如 Q-xxxxxxxx-1）或题目编号，可传多次"
    )
    fig_apply.add_argument("--apply", action="store_true", help="真正写入题库（会生成题目新版本并保留旧版本）")
    fig_apply.add_argument("--dry-run", action="store_true", help="明确只预览不写入（默认即预览，不可与 --apply 同用）")

    fig_layout = reg.add(
        "figure-layout",
        cmd_figure_layout,
        show_figure_layout,
        aliases=["figure_layout"],
        help="只读查看一道题当前每张配图的版式（宽/排法/对齐/锚点/同行/编号/图注）",
    )
    fig_layout.add_argument("paper")
    fig_layout.add_argument("card")

    layout_chk = reg.add(
        "layout-check",
        cmd_layout_check,
        show_layout_check,
        aliases=["layout_check"],
        help="配图排版自检：检查环绕降级、栏宽占比、剩余文字宽度、跨页风险与 A3 双栏冲突并给出建议",
    )
    layout_chk.add_argument("paper")
    layout_chk.add_argument("--cards", help="可选题号列表，逗号分隔，例如 1,2,3")
    layout_chk.add_argument("--paper", dest="paper_size", choices=["a4", "a3"], default="a4", help="纸张规格：a4 或 a3")
    layout_chk.add_argument("--columns", type=int, choices=[1, 2], help="栏数：1 或 2（a4 默认 1，a3 默认 2）")
    layout_chk.add_argument("--seal-line", action="store_true", help="是否按含密封线栏宽检测")
