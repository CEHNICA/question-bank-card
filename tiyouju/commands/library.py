"""正式题库检索、编辑、回收站、元数据、组卷导出、OneNote 与文件夹命令注册。"""

from __future__ import annotations

from ..core import TYPES
from ..folders import SORT_MODES, cmd_folders, show_folders
from ..library import (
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
from .registry import CommandRegistry


def register(reg: CommandRegistry) -> None:
    common = reg.common

    library = reg.add("library", cmd_library, show_library, help="在正式题库里搜题")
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

    edit_lib = reg.add(
        "edit-library",
        cmd_edit_library,
        show_edit_library,
        help="直接编辑已入库题目（题面/选项/题型/配图/原卷范围/答案解析），生成新版本",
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

    trash_p = reg.add("library-trash", cmd_library_trash, show_library_trash, help="查看题库回收站（已下架题目与归档资料）")
    trash_p.add_argument("--summary", action="store_true", help="只返回计数")

    withdraw_p = reg.add("withdraw", cmd_withdraw, show_withdraw, help="把题目从题库撤回（移入回收站）")
    withdraw_p.add_argument("refs", nargs="+", help="题目 UUID 或 Q-xxxxxxxx 短码")

    restore_p = reg.add("restore", cmd_restore, show_restore, help="从回收站恢复已撤回的题目")
    restore_p.add_argument("refs", nargs="+", help="题目 UUID 或 Q-xxxxxxxx 短码")

    purge_p = reg.add("purge", cmd_purge, show_purge, help="永久删除回收站里的题目（不可恢复，须加 --confirm）")
    purge_p.add_argument("refs", nargs="+", help="题目 UUID 或 Q-xxxxxxxx 短码")
    purge_p.add_argument("--confirm", action="store_true", help="确认永久删除")

    stats_p = reg.add("stats", cmd_stats, show_stats, help="只读统计全库或指定试卷的题型、审核、答案与 OneNote 全景")
    stats_p.add_argument("--paper", help="可选：只统计某一份试卷或教材")

    locate = reg.add(
        "locate", cmd_locate, show_locate, help="通过题目身份证短码（如 Q-xxxxxxxx）、UUID 或定位文本秒查一道题"
    )
    locate.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或整段复制的定位文本")

    detail_p = reg.add(
        "detail", cmd_detail, show_detail, help="读取单题完整版本历史、多源证据、已保存答案解析与本机原图"
    )
    detail_p.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")

    links_p = reg.add("links", cmd_links, show_links, help="查看或设置已入库题的参考链接（不改题面，不生成新版本）")
    links_p.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")
    links_p.add_argument(
        "--link",
        action="append",
        help="参考链接，可写多次；URL，或 URL|说明|YYYY-MM-DD|秒点（如270或04:30，可带04:30-05:00区间）",
    )
    links_p.add_argument("--clear", action="store_true", help="清空本题全部参考链接")

    annotate_p = reg.add(
        "annotate", cmd_annotate, show_annotate, help="查看或设置已入库题的名称与备注（不改题面，不生成新版本）"
    )
    annotate_p.add_argument("ref", nargs="+", help="Q-xxxxxxxx、UUID 或完整定位文本")
    annotate_p.add_argument("--name", help="题目名称（最多 80 字）")
    annotate_p.add_argument("--note", help="备注（最多 4000 字）")
    annotate_p.add_argument("--clear-name", action="store_true", help="清空题目名称")
    annotate_p.add_argument("--clear-note", action="store_true", help="清空备注")

    annotations_p = reg.add(
        "annotations", cmd_annotations, show_annotations, help="导出/导入题卡名称、备注与参考链接（轻量 JSON）"
    )
    annotations_sub = annotations_p.add_subparsers(dest="annotations_command", metavar="动作")
    a_export = annotations_sub.add_parser("export", parents=[common], help="把注释导出成 JSON 文件")
    a_export.add_argument("file", help="导出的 UTF-8 JSON 文件路径")
    a_import = annotations_sub.add_parser("import", parents=[common], help="从 JSON 文件导入注释")
    a_import.add_argument("file", help="要导入的 UTF-8 JSON 文件路径")
    a_import.add_argument("--overwrite", action="store_true", help="覆盖已有名称/备注（默认只补空）")
    a_import.add_argument("--dry-run", action="store_true", help="只预览会改哪些题，不写库")

    clear_p = reg.add(
        "clear-ai-answers",
        cmd_clear_ai_answers,
        show_clear_ai_answers,
        help="批量清除已入库题的 AI 参考答案（默认预览，--apply 清除，可撤销）",
    )
    clear_p.add_argument("questions", nargs="*", help="题目编号（Q-xxxxxxxx 或 UUID），可多个")
    clear_p.add_argument("--paper", help="按整份试卷清除")
    clear_p.add_argument("--group-id", type=int, help="按题组编号清除")
    clear_p.add_argument("--all", action="store_true", help="清除全库（先 --dry-run 看清数量）")
    clear_p.add_argument("--apply", action="store_true", help="真正清除；默认只预览")
    clear_p.add_argument("--dry-run", action="store_true", help="明确只预览不清除（默认即预览，不可与 --apply 同用）")
    clear_p.add_argument("--undo", metavar="批次", help="按批次号撤销一次清除")

    relation = reg.add("relation", cmd_relation, show_relation, help="添加、移除或查看问题脉络")
    relation.add_argument("action", choices=["add", "remove", "tree", "import"])
    relation.add_argument("parent_id", help="题目编号，import 时填写 JSON 文件路径")
    relation.add_argument("child_id", nargs="?")
    relation.add_argument(
        "--type", dest="relation_type", choices=["guiding", "subproblem", "variant", "prerequisite"], default="guiding"
    )
    relation.add_argument("--order", dest="sort_order", type=int, default=0)
    relation.add_argument("--note", default="")

    regroup_p = reg.add("regroup", cmd_regroup, show_regroup, help="把已入库题目挪到另一题组（保留审核状态，可撤销）")
    regroup_p.add_argument("refs", nargs="*", help="题目编号（Q-xxxxxxxx 或 UUID），可多个")
    regroup_p.add_argument("--group-id", type=int, help="目标题组编号（须属于同一份资料）")
    regroup_p.add_argument("--group-title", help="目标题组标题（找不到就在该资料里新建）")
    regroup_p.add_argument("--dry-run", action="store_true", help="只预览会改哪些题，不写库")
    regroup_p.add_argument("--undo", metavar="批次", help="按批次号撤销一次改组")

    tags_p = reg.add("tags", cmd_tags, show_tags, help="只读查看当前用户的知识点与方法标签目录")
    tags_p.add_argument("--kind", choices=["knowledge", "method"], help="筛选知识点或方法标签")

    usage_p = reg.add("usage", cmd_usage, show_usage, help="只读查看近期组卷出题记录（防撞车）")
    usage_p.add_argument("--limit", type=int, default=20)

    drafts_p = reg.add("drafts", cmd_drafts, show_drafts, help="查看、创建或更新组卷草稿（不提供删除草稿命令）")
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

    export_p = reg.add(
        "export",
        cmd_export,
        show_export,
        help="把组卷草稿或指定题目导出为 PDF / Word（服务端自动排版公式，不需要打开预览）",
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

    dedup_p = reg.add("dedup", cmd_dedup, show_dedup, help="只读扫描潜在重题簇与变式建议（不自动合并删除）")
    dedup_sub = dedup_p.add_subparsers(dest="dedup_command", required=True, metavar="动作")
    dedup_sub.add_parser("scan", parents=[common], help="执行全库相似度扫描")

    var_p = reg.add("variants", cmd_variants, show_variants, help="绑定或解除可互换变式题组（可互逆还原）")
    var_sub = var_p.add_subparsers(dest="variants_command", required=True, metavar="动作")
    v_bind = var_sub.add_parser("bind", parents=[common], help="将 2 道及以上题目绑定为变式题组")
    v_bind.add_argument("questions", nargs="+", help="Q-xxxxxxxx 短码或 UUID")
    v_unbind = var_sub.add_parser("unbind", parents=[common], help="解除一道题的变式题组绑定")
    v_unbind.add_argument("question", help="Q-xxxxxxxx 短码或 UUID")

    on_p = reg.add(
        "onenote", cmd_onenote, show_onenote, help="读取或跳转与题目关联的 OneNote 笔记（严格只读内容，不删改已有笔记）"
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


def register_folders(reg: CommandRegistry) -> None:
    common = reg.common
    folders = reg.add(
        "folders",
        cmd_folders,
        show_folders,
        help="查看并整理软件内的文件夹、教材章节目录与个人标签分组（直接生效且可撤销）",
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
