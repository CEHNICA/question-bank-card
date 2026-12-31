"""资源社区命令注册：登录态、范围统计、本地打包、上传与任务进度/取消。"""

from __future__ import annotations

from ..community import cmd_community, show_community
from .registry import CommandRegistry

ORIGINALITY = ("compiled", "original")
SHARE_FIELD_CHOICES = ("links", "display_name", "note", "drafts")


def register(reg: CommandRegistry) -> None:
    common = reg.common

    community = reg.add(
        "community", cmd_community, show_community, use_common=False, help="把题库内容发布到内置资源社区"
    )
    subs = community.add_subparsers(dest="community_command", required=True, metavar="子命令")

    # 登录态（只读）
    subs.add_parser("session", parents=[common], help="查看本机连接的社区账号与角色")

    # 范围统计（只读）
    counts = subs.add_parser("counts", parents=[common], help="统计选定范围可分享的题数与附加信息数量")
    _scope_args(counts)

    # 本地打包（不上传）
    export = subs.add_parser("export", parents=[common], help="把选定范围打成社区题包到本地目录，不上传")
    export.add_argument("--dest", required=True, help="题包保存目录")
    _scope_args(export, include_question=False)
    export.add_argument("--include-originals", action="store_true", help="附带原卷文件（需另行确认版权）")
    export.add_argument(
        "--share-field",
        dest="share_fields",
        action="append",
        choices=SHARE_FIELD_CHOICES,
        help="随题包带出的附加信息，可多次指定：links 链接、display_name 署名、note 备注、drafts 草稿",
    )

    # 发起上传
    upload = subs.add_parser("upload", parents=[common], help="后台打包并上传到资源社区")
    _scope_args(upload)
    upload.add_argument("--title", required=True, help="题包标题（至少 2 个字）")
    upload.add_argument("--stage", default="高中", help="学段，默认高中")
    upload.add_argument("--subject", default="数学", help="学科，默认数学")
    upload.add_argument("--year", default="", help="年份，例如 2026")
    upload.add_argument("--tag", dest="tags", action="append", default=[], help="目录标签，可多次指定")
    upload.add_argument(
        "--originality", choices=ORIGINALITY, default="compiled", help="compiled 汇编（默认）/ original 原创"
    )
    upload.add_argument("--price-yuan", default="0", help="定价（元），默认 0 免费")
    upload.add_argument("--description", default="", help="题包简介")
    upload.add_argument("--include-originals", action="store_true", help="附带原卷文件")
    upload.add_argument("--include-onenote", action="store_true", help="附带 OneNote 笔记")
    upload.add_argument(
        "--share-field",
        dest="share_fields",
        action="append",
        choices=SHARE_FIELD_CHOICES,
        help="随题包带出的附加信息，可多次指定",
    )
    upload.add_argument("--source-label", default="", help="题包来源标注（展示给社区浏览者）")
    upload.add_argument("--site-url", default="", help="社区站点地址，默认用本机授权站点")
    upload.add_argument(
        "--confirm-rights", action="store_true", help="明确确认你有权分发这份题包（版权由使用者本人确认，必填）"
    )
    upload.add_argument(
        "--confirm-originals", action="store_true", help="附带原卷时，确认原卷版权归属（--include-originals 时必填）"
    )

    # 任务进度 / 历史（只读）
    subs.add_parser("tasks", parents=[common], help="查看进行中的上传任务与历史记录")

    cancel = subs.add_parser("cancel", parents=[common], help="取消正在进行的上传任务")
    cancel.add_argument("task_id", help="tasks 返回的任务编号")


def _scope_args(parser, include_question: bool = True):
    """注册互斥的分享范围参数，返回互斥组。"""
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--paper", dest="papers", action="append", metavar="PAPER", help="按试卷/教材，可多次指定（名称、缩写或 UUID）"
    )
    group.add_argument(
        "--folder", dest="folders", action="append", metavar="FOLDER", help="按目录文件夹，可多次指定（名称或 UUID）"
    )
    if include_question:
        group.add_argument(
            "--question",
            dest="questions",
            action="append",
            metavar="QUESTION",
            help="单题分享，只能选一道（UUID 或定位码）",
        )
    return group
