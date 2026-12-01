"""Turn a ``qb-ui`` snapshot into the compact text tree the assistant reads."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

ROLE_NAMES = {
    "banner": "顶栏",
    "header": "顶栏",
    "navigation": "导航",
    "main": "主区",
    "complementary": "侧栏",
    "contentinfo": "底栏",
    "footer": "底栏",
    "region": "区域",
    "group": "分组",
    "toolbar": "工具栏",
    "form": "表单",
    "search": "搜索区",
    "dialog": "对话框",
    "alertdialog": "警告框",
    "menu": "菜单",
    "menubar": "菜单栏",
    "menuitem": "菜单项",
    "tablist": "选项卡",
    "tab": "选项卡",
    "tabpanel": "选项卡面板",
    "tree": "树",
    "treeitem": "树项",
    "list": "列表",
    "listitem": "列表项",
    "table": "表格",
    "row": "行",
    "cell": "单元格",
    "columnheader": "列标题",
    "rowheader": "行标题",
    "article": "卡片",
    "heading": "标题",
    "paragraph": "段落",
    "text": "文本",
    "button": "按钮",
    "link": "链接",
    "textbox": "输入框",
    "searchbox": "搜索框",
    "combobox": "下拉框",
    "listbox": "列表框",
    "option": "选项",
    "checkbox": "复选框",
    "radio": "单选",
    "switch": "开关",
    "slider": "滑块",
    "spinbutton": "数字框",
    "progressbar": "进度条",
    "status": "状态",
    "alert": "警告",
    "img": "图片",
    "image": "图片",
    "iframe": "内嵌页",
    "canvas": "画布",
    "separator": "分隔条",
}

STRUCTURAL_ROLES = {
    "banner",
    "header",
    "navigation",
    "main",
    "complementary",
    "contentinfo",
    "footer",
    "region",
    "group",
    "toolbar",
    "form",
    "search",
    "dialog",
    "alertdialog",
    "menu",
    "menubar",
    "tablist",
    "tabpanel",
    "tree",
    "list",
    "table",
    "row",
    "article",
    "heading",
    "img",
    "image",
    "iframe",
    "canvas",
}
TEXT_ROLES = {"paragraph", "text", "status", "alert", "cell", "listitem", "option"}
ACTION_ROLES = {
    "button",
    "link",
    "textbox",
    "searchbox",
    "combobox",
    "listbox",
    "checkbox",
    "radio",
    "switch",
    "slider",
    "spinbutton",
    "menuitem",
    "tab",
    "treeitem",
    "option",
}
NOTICE_LABELS = {"success": "成功", "error": "错误", "warn": "警告", "warning": "警告", "info": ""}
VALUE_LABELS = {
    "all": "全部",
    "selected": "只看篮里",
    "recent": "最近入库",
    "source": "原卷顺序",
    "number": "按题号",
    "single_choice": "单选题",
    "multiple_choice": "多选题",
    "fill_blank": "填空题",
    "true_false": "判断题",
    "free_response": "解答题",
    "unknown": "题型未定",
    "human": "人工通过",
    "ai": "AI 通过",
    "yes": "有",
    "no": "无",
    "settings": "设置页",
    "review": "审核页",
    "entry": "录题页",
    "library": "题库",
    "eagle": "工作台",
}
FILTER_LABELS = {
    "source": "来源",
    "type": "题型",
    "review": "审核",
    "answer": "答案",
    "tag": "标签",
    "keyword": "搜索",
    "date": "日期",
}
ACTION_LABELS = {
    "click": "点击",
    "input": "输入",
    "change": "修改",
    "key": "按键",
    "dialog-open": "打开弹窗",
    "dialog-close": "关闭弹窗",
    "menu-open": "打开菜单",
    "menu-close": "关闭菜单",
    "navigate": "跳转",
    "toast": "提示",
    "toast-close": "收起提示",
}
CONTEXT_LABELS = {
    "paper": "试卷",
    "paper_name": "试卷",
    "paper_id": "试卷编号",
    "question": "当前题",
    "current": "当前题",
    "current_question": "当前题",
    "question_id": "题目编号",
    "questions": "题目数",
    "selected": "已选",
    "folder": "文件夹",
    "mode": "模式",
    "view": "视图",
    "q": "搜索",
    "sort": "排序",
    "tag": "标签",
    "scale": "界面缩放",
    "zoom": "缩放",
    "job": "任务",
    "count": "数量",
}


def _clip(value: Any, limit: int = 160) -> str:
    text = " ".join(str(value or "").replace("\x00", " ").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _role_name(node: dict) -> str:
    role = _clip(node.get("role"), 40)
    return ROLE_NAMES.get(role, role or "节点")


def _ref(node: dict) -> str:
    return _clip(node.get("ref"), 24)


def _node_text(node: dict) -> str:
    name = _clip(node.get("name"), 100)
    text = _clip(node.get("text"), 160)
    if name:
        return name
    return text


def _value_text(node: dict) -> str:
    role = _clip(node.get("role"), 40)
    if role not in {"textbox", "searchbox", "combobox", "spinbutton", "slider"}:
        return ""
    value = node.get("value")
    if node.get("secret"):
        return "值：••••"
    if value is None or value == "":
        return "空"
    return f"值：{_clip(value, 120)}"


def _state_text(node: dict) -> str:
    raw_state = node.get("state")
    state: dict = raw_state if isinstance(raw_state, dict) else {}
    flags: list[str] = []

    def flag(name: str, label: str) -> None:
        if state.get(name) is True or node.get(name) is True:
            flags.append(label)

    if state.get("disabled") or node.get("disabled"):
        reason = _clip(node.get("disabled_reason"), 80)
        flags.append("不可用" + (f"：{reason}" if reason else ""))
    if state.get("checked") is True or node.get("checked") is True:
        flags.append("已选中")
    elif state.get("checked") is False:
        flags.append("未选中")
    if state.get("selected") is True:
        flags.append("已选中")
    if state.get("expanded") is True:
        flags.append("展开")
    elif state.get("expanded") is False:
        flags.append("收起")
    pressed = state.get("pressed")
    if pressed is True:
        flags.append("按下")
    elif pressed == "mixed":
        flags.append("部分按下")
    elif pressed is False:
        flags.append("未按下")
    if state.get("required"):
        flags.append("必填")
    if state.get("readonly"):
        flags.append("只读")
    if state.get("invalid"):
        flags.append("无效")
    if state.get("busy"):
        flags.append("忙")
    if node.get("offscreen"):
        flags.append("在可视区外")
    if node.get("secret"):
        flags.append("已脱敏")
    if node.get("protected"):
        flags.append("人工编辑区")
    if node.get("human_only"):
        flags.append("人工确认")
    if node.get("truncated"):
        flags.append("文字被截断")
    current = state.get("current") or node.get("current")
    if current:
        flags.append("当前" if current is True else f"当前：{_clip(current, 40)}")
    return "（" + "、".join(flags) + "）" if flags else ""


def _hint_text(node: dict) -> str:
    hint = _clip(node.get("hint"), 100)
    return f"提示：{hint}" if hint else ""


def _options_text(node: dict) -> str:
    options = node.get("options")
    if not isinstance(options, list) or not options:
        return ""
    shown = []
    for item in options[:8]:
        label = (item.get("label") or item.get("value") or "") if isinstance(item, dict) else item
        text = _clip(label, 30)
        if text:
            shown.append(text)
    if not shown:
        return ""
    more = "…" if len(options) > 8 else ""
    return "选项：" + "、".join(shown) + more


def _bounds_text(node: dict, detail: str) -> str:
    if detail != "full":
        return ""
    bounds = node.get("bounds")
    if not isinstance(bounds, list) or len(bounds) != 4:
        return ""
    try:
        values = [int(round(float(item))) for item in bounds]
    except (TypeError, ValueError):
        return ""
    return f"位置：[{values[0]},{values[1]} {values[2]}×{values[3]}]"


def _node_line(node: dict, detail: str) -> str:
    ref = _ref(node)
    prefix = f"[{ref}] " if ref else ""
    role = _role_name(node)
    name = _node_text(node)
    parts = [f"{prefix}{role}"]
    if name and name != role:
        parts.append(f"「{name}」")
    for extra in (
        _value_text(node),
        _state_text(node),
        _options_text(node),
        _hint_text(node),
        _bounds_text(node, detail),
    ):
        if extra:
            parts.append(extra)
    return " ".join(parts)


def _should_print(node: dict, detail: str) -> bool:
    role = _clip(node.get("role"), 40)
    if node.get("actionable") or role in ACTION_ROLES:
        return True
    if role in STRUCTURAL_ROLES:
        return bool(_node_text(node)) or role in {
            "dialog",
            "alertdialog",
            "heading",
            "img",
            "image",
            "canvas",
            "iframe",
        }
    if detail == "full" and role in TEXT_ROLES:
        return bool(_node_text(node))
    return False


def _render_nodes(nodes: Iterable[dict], depth: int, lines: list[str], *, detail: str, max_lines: int) -> None:
    for node in nodes:
        if not isinstance(node, dict):
            continue
        if len(lines) >= max_lines:
            return
        printed = _should_print(node, detail)
        if printed:
            lines.append("  " * min(depth, 16) + _node_line(node, detail))
        children = node.get("children")
        if isinstance(children, list) and children:
            _render_nodes(children, depth + (1 if printed else 0), lines, detail=detail, max_lines=max_lines)


def _find_node(nodes: Iterable[dict], ref: str, trail: list[dict] | None = None) -> tuple[dict | None, list[dict]]:
    trail = trail or []
    for node in nodes:
        if not isinstance(node, dict):
            continue
        if _ref(node) == ref:
            return node, trail
        children = node.get("children")
        if isinstance(children, list):
            found, found_trail = _find_node(children, ref, [*trail, node])
            if found is not None:
                return found, found_trail
    return None, []


def _value_label(value: Any) -> str:
    text = _clip(value, 80)
    return VALUE_LABELS.get(text, text)


def _context_lines(context: Any) -> list[str]:
    if not isinstance(context, dict) or not context:
        return []
    lines: list[str] = []
    shown = context.get("shown")
    total = context.get("total")
    if shown is not None or total is not None:
        lines.append(f"显示 {shown if shown is not None else '?'} / {total if total is not None else '?'}")
    basket = context.get("basket", context.get("selected_count"))
    if basket is not None:
        lines.append(f"试题篮 {basket}")
    filters = context.get("filters")
    if isinstance(filters, dict) and filters:
        pairs = [
            f"{FILTER_LABELS.get(key, key)}={_value_label(value)}"
            for key, value in filters.items()
            if value not in (None, "", False)
        ]
        if pairs:
            lines.append("筛选：" + " · ".join(pairs[:8]))
    elif context.get("filter"):
        lines.append(f"筛选：{_value_label(context.get('filter'))}")
    dirty = context.get("dirty")
    if dirty is True:
        lines.append("有未保存改动")
    elif dirty is False and context.get("editing"):
        lines.append("已保存")
    used = {"shown", "total", "basket", "selected_count", "filters", "filter", "dirty", "editing"}
    for key, value in context.items():
        if key in used or key.startswith("_") or value in (None, "", False, {}, []):
            continue
        label = CONTEXT_LABELS.get(key, key)
        if isinstance(value, dict):
            pairs = [f"{child_key}={_clip(child_value, 36)}" for child_key, child_value in value.items()]
            if pairs:
                lines.append(f"{label}：" + " · ".join(pairs[:6]))
        elif isinstance(value, list):
            lines.append(f"{label}：" + "、".join(_clip(item, 24) for item in value[:6]))
        else:
            lines.append(f"{label}：{_value_label(value)}")
        if len(lines) >= 10:
            break
    return lines[:10]


def _dialog_text(dialogs: list) -> str:
    if not dialogs:
        return "无"
    parts = []
    for item in dialogs[:4]:
        if not isinstance(item, dict):
            continue
        title = _clip(item.get("title") or item.get("name"), 60) or "未命名"
        ref = _ref(item)
        suffix = "（未保存）" if item.get("dirty") else ""
        parts.append(f"[{ref}] {title}{suffix}" if ref else f"{title}{suffix}")
    return "；".join(parts) if parts else "无"


def _focus_text(focus: Any) -> str:
    if not isinstance(focus, dict):
        return "无"
    ref = _ref(focus)
    role = _role_name(focus)
    name = _clip(focus.get("name"), 60)
    bits = [f"[{ref}]" if ref else "", role, f"「{name}」" if name else ""]
    return " ".join(bit for bit in bits if bit) or "无"


def _notice_line(item: dict) -> str:
    kind = _clip(item.get("kind") or item.get("tone"), 20)
    label = NOTICE_LABELS.get(kind, kind)
    text = _clip(item.get("text") or item.get("message"), 140)
    return f"{label}：{text}" if label else text


def _recent_line(item: dict) -> str:
    at = _clip(item.get("at"), 24)
    action = ACTION_LABELS.get(_clip(item.get("action"), 20), _clip(item.get("action"), 20)) or "事件"
    target = _clip(item.get("target"), 60)
    if action == "fetch":
        method = _clip(item.get("method"), 8)
        path = _clip(item.get("path"), 90)
        status = item.get("status")
        ms = item.get("ms")
        tail = f"{status}" if status is not None else ""
        if ms is not None:
            tail += f" {ms}ms" if tail else f"{ms}ms"
        return " ".join(part for part in (at, f"{method} {path}".strip(), tail) if part)
    if target:
        return f"{at} {action}「{target}」".strip()
    return f"{at} {action}".strip()


def _footer(snapshot: dict, detail: str) -> str:
    raw_stats = snapshot.get("stats")
    stats: dict = raw_stats if isinstance(raw_stats, dict) else {}
    revision = snapshot.get("revision", "?")
    actions = stats.get("actions", 0)
    nodes = stats.get("nodes", 0)
    parts = [f"快照 #{revision}", f"{actions} 个可操作项", f"{nodes} 个节点"]
    if stats.get("truncated"):
        parts.append(f"已截断，另有 {stats.get('omitted', 0)} 个节点")
    if detail != "full":
        parts.append("用 full 看正文，用 focus 看某一块")
    return " · ".join(parts)


def render(snapshot: dict, *, detail: str = "summary", focus: str = "") -> str:
    detail = "full" if str(detail).lower() == "full" else "summary"
    raw_page = snapshot.get("page")
    page: dict = raw_page if isinstance(raw_page, dict) else {}
    lines: list[str] = []
    title = _clip(page.get("title"), 100) or "题有据"
    if not title.startswith("题有据"):
        title = "题有据 · " + title
    lines.append(title)
    raw_viewport = page.get("viewport")
    viewport: dict = raw_viewport if isinstance(raw_viewport, dict) else {}
    url = _clip(page.get("url"), 160)
    size = ""
    if viewport:
        size = f"{viewport.get('w', '?')}×{viewport.get('h', '?')}"
        if viewport.get("dpr") is not None:
            size += f"  dpr {viewport.get('dpr')}"
        if viewport.get("zoom") not in (None, 1, "1"):
            size += f"  zoom {viewport.get('zoom')}"
    ready = "就绪" if page.get("ready") else "加载中"
    lines.append("  ".join(part for part in (url, size, ready) if part))

    for item in _context_lines(snapshot.get("context")):
        lines.append(item)
    lines.append("焦点  " + _focus_text(snapshot.get("focus")))
    lines.append("弹窗  " + _dialog_text(snapshot.get("dialogs") or []))

    notices = [item for item in (snapshot.get("notices") or []) if isinstance(item, dict)]
    if notices:
        lines.append("提示  " + "；".join(_notice_line(item) for item in notices[:3]))
    errors = [item for item in (snapshot.get("errors") or []) if isinstance(item, dict)]
    if errors:
        lines.append("报错  " + "；".join(_notice_line(item) for item in errors[:3]))

    lines.append("")
    tree = snapshot.get("tree")
    if isinstance(tree, dict):
        tree = [tree]
    if not isinstance(tree, list):
        tree = []
    if focus:
        node, trail = _find_node(tree, focus)
        if node is None:
            lines.append(f"找不到 ref {focus}；下面是当前界面的摘要。")
            _render_nodes(tree, 0, lines, detail=detail, max_lines=400)
        else:
            if trail:
                breadcrumb = " › ".join(
                    (f"{_role_name(item)}「{_node_text(item)}」" if _node_text(item) else _role_name(item))
                    for item in trail
                )
                lines.append(f"位置：{breadcrumb}")
            else:
                lines.append("位置：当前页顶层")
            lines.append(_node_line(node, "full"))
            _render_nodes(node.get("children") or [], 1, lines, detail="full", max_lines=600)
    else:
        _render_nodes(tree, 0, lines, detail=detail, max_lines=400 if detail == "summary" else 1200)

    hidden = [row for row in (snapshot.get("hidden") or []) if isinstance(row, dict)]
    if hidden:
        lines.append("")
        lines.append("隐藏的控件")
        for row in hidden[:10]:
            reason = _clip(row.get("reason"), 100)
            lines.append(
                f"  [{_ref(row)}] {_role_name(row)}「{_node_text(row)}」" + (f"  原因：{reason}" if reason else "")
            )

    recent = [row for row in (snapshot.get("recent") or []) if isinstance(row, dict)]
    if recent:
        lines.append("")
        lines.append("最近")
        for row in recent[-5:]:
            lines.append("  " + _recent_line(row))

    lines.append("")
    lines.append(_footer(snapshot, detail))
    return "\n".join(lines).rstrip() + "\n"
