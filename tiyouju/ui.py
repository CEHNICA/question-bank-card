"""Read-only command-line access to the app's semantic UI snapshot."""

from __future__ import annotations

import json
import urllib.parse

from .core import Client, CliError


def _query(**values) -> str:
    return urllib.parse.urlencode({key: value for key, value in values.items() if value not in (None, "")})


def _old_app(error: CliError) -> None:
    if "404" in str(error):
        raise CliError("当前题有据版本还没有界面桥，请升级软件后再试。") from None


def ui_get(client: Client, path: str, **kwargs) -> dict:
    try:
        return client.get(path, **kwargs)
    except CliError as error:
        _old_app(error)
        raise


def ui_post(client: Client, path: str, body: dict | None = None, **kwargs) -> dict:
    try:
        return client.post(path, body, **kwargs)
    except CliError as error:
        _old_app(error)
        raise


def cmd_ui(client: Client, args) -> dict:
    """Read the current screen, recent UI events, or the bridge's tab list."""
    action = getattr(args, "ui_command", None) or "snapshot"
    if action == "snapshot":
        params = {
            "detail": "full" if getattr(args, "full", False) else "summary",
            "focus": getattr(args, "focus", None),
            "wait": getattr(args, "wait_seconds", 0),
            "tab": getattr(args, "tab", None),
        }
        if getattr(args, "json", False):
            params["include_snapshot"] = "1"
        result = ui_get(client, "/api/ui/agent/state?" + _query(**params), timeout=15)
        result["view"] = "snapshot"
        return result
    if action == "wait":
        timeout = max(0.1, min(float(getattr(args, "timeout", 20) or 20), 25.0))
        payload = {"since": int(getattr(args, "since", 0) or 0), "timeout": timeout, "tab": getattr(args, "tab", None)}
        if getattr(args, "json", False):
            payload["include_snapshot"] = True
        result = ui_post(client, "/api/ui/agent/wait", payload, timeout=timeout + 10)
        result["view"] = "wait"
        return result
    if action == "history":
        result = ui_get(
            client,
            "/api/ui/agent/history?" + _query(limit=getattr(args, "limit", 30), tab=getattr(args, "tab", None)),
            timeout=15,
        )
        result["view"] = "history"
        return result
    if action == "status":
        result = ui_get(client, "/api/ui/agent/status", timeout=10)
        result["view"] = "status"
        return result
    raise CliError(f"不支持的界面命令：{action}")


EVENT_LABELS = {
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


def _event_line(item: dict) -> str:
    at = str(item.get("at") or "").strip()
    raw_action = str(item.get("action") or "事件").strip()
    action = EVENT_LABELS.get(raw_action, raw_action)
    target = str(item.get("target") or "").strip()
    if raw_action == "fetch":
        action = "fetch"
    if action == "fetch":
        method = str(item.get("method") or "").strip()
        path = str(item.get("path") or "").strip()
        status = item.get("status")
        ms = item.get("ms")
        tail = f" {status}" if status is not None else ""
        if ms is not None:
            tail += f" {ms}ms"
        return f"{at}  {method} {path}{tail}".strip()
    if target:
        return f"{at}  {action}「{target}」".strip()
    return f"{at}  {action}".strip()


def _show_history(result: dict) -> str:
    meta = result.get("meta") or {}
    lines = [
        f"界面最近记录（{meta.get('kind') or '页面'} {meta.get('url') or ''} · 快照 #{meta.get('revision', '?')}）"
    ]
    recent = result.get("recent") or []
    errors = result.get("errors") or []
    notices = result.get("notices") or []
    lines.append("")
    lines.append("最近操作" + ("" if recent else "：无"))
    for item in recent[-20:]:
        if isinstance(item, dict):
            lines.append("  " + _event_line(item))
    if errors:
        lines.append("")
        lines.append("报错")
        for item in errors[-10:]:
            if isinstance(item, dict):
                lines.append("  " + str(item.get("at") or "") + "  " + str(item.get("text") or ""))
    if notices:
        lines.append("")
        lines.append("提示")
        for item in notices[-10:]:
            if isinstance(item, dict):
                kind = str(item.get("kind") or "").strip()
                label = {"success": "成功", "error": "错误", "warn": "警告", "warning": "警告"}.get(kind, kind)
                lines.append(
                    "  "
                    + str(item.get("at") or "")
                    + "  "
                    + (label + "：" if label else "")
                    + str(item.get("text") or "")
                )
    return "\n".join(lines)


def _show_status(result: dict) -> str:
    lines = [f"界面桥（{result.get('schema') or 'qb-ui'} · v{result.get('bridge_version', '?')}）"]
    tabs = result.get("tabs") or []
    if not tabs:
        lines.append("  还没有页面报上来。打开题有据窗口后再试。")
        return "\n".join(lines)
    for tab in tabs:
        if not isinstance(tab, dict):
            continue
        flags = []
        if tab.get("watching"):
            flags.append("正在观察")
        if tab.get("leaving"):
            flags.append("正在离开")
        last_seen = tab.get("last_seen_seconds")
        if last_seen is not None and last_seen > 25:
            flags.append("可能已关闭")
        age = tab.get("age_seconds")
        age_text = f"{age} 秒前" if age is not None else ""
        title = str(tab.get("title") or "").strip()
        lines.append(
            f"  {tab.get('kind') or '页面'}  {tab.get('url') or ''}  快照 #{tab.get('revision', '?')}"
            f"  {age_text}" + (f"  [{'、'.join(flags)}]" if flags else "")
        )
        if title:
            lines.append(f"    {title}")
        lines.append(
            f"    可操作 {tab.get('actions', 0)} 项 · 节点 {tab.get('nodes', 0)} 个"
            + (" · 已截断" if tab.get("truncated") else "")
        )
    return "\n".join(lines)


def show_ui(result: dict) -> str:
    view = result.get("view")
    if view in {"snapshot", "wait"}:
        text = str(result.get("text") or "").strip()
        meta = result.get("meta") or {}
        if view == "wait" and not result.get("changed"):
            return f"界面在等待时间内没有变化（快照 #{meta.get('revision', '?')}）。"
        if meta.get("stale"):
            text += "\n（注意：页面没有及时回应，上面可能是上一帧。）"
        return text or json.dumps(result, ensure_ascii=False, indent=2)
    if view == "history":
        return _show_history(result)
    if view == "status":
        return _show_status(result)
    return json.dumps(result, ensure_ascii=False, indent=2)
