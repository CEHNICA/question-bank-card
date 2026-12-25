"""MCP 工具模块：figures。"""

from __future__ import annotations

from typing import Any

from ..core import Client, CliError
from ..figures_batch import cmd_figures_apply, cmd_figures_export
from ..ingest import cmd_figure_layout, cmd_figures, cmd_layout_check
from .registry import CARD, PAPER, McpRegistry, _ns, _schema


def _handle_set_figures(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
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


def _handle_export_question_figures(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_figures_export(
        client, _ns(folder=a.get("folder", ""), question=a.get("question", ""), out=a.get("out_dir", ""))
    ), []


def _handle_apply_question_figures(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_figures_apply(
        client,
        _ns(
            manifest=a.get("manifest", ""),
            from_dir=a.get("from_dir"),
            only=a.get("only") or [],
            apply=bool(a.get("apply")),
        ),
    ), []


def _handle_get_figure_layout(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_figure_layout(client, _ns(paper=a.get("paper", ""), card=a.get("card", ""))), []


def _handle_check_layout(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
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


def register(reg: McpRegistry) -> None:
    """配图绑定、批量导出/写回与版面检查。"""
    reg.add(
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
        _handle_set_figures,
    )
    reg.add(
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
        _handle_export_question_figures,
    )
    reg.add(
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
        _handle_apply_question_figures,
    )
    reg.add(
        "get_figure_layout",
            "只读读取一道题当前每张配图的版式元数据（index/slot/width_mm/mode/align/anchor/row_group/number/caption）及可用锚点候选。",
            _schema({"paper": PAPER, "card": CARD}, ["paper", "card"]),
        _handle_get_figure_layout,
    )
    reg.add(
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
        _handle_check_layout,
    )
