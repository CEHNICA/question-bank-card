"""资源社区：查看登录态、统计可分享范围、本地打包与上传到内置资源社区。

后端已有全部 HTTP 接口（见 backend/core/transfer_views.py），这里只把它们封装成
与现有命令一致的 CLI 子命令。版权确认不能由助手代勾：附带原卷、确认分发权利都要
使用者用显式开关确认。
"""

from __future__ import annotations

import json
import urllib.parse
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .core import Client, CliError, find_paper
from .library import resolve_publication_id

# 允许随题包一起带出的附加信息；paper 范围额外允许 drafts（待核对草稿）。
SHARE_FIELDS = ("links", "display_name", "note", "drafts")


def _resolve_scope(client: Client, args) -> dict:
    """把 --paper / --folder / --question 解析成后端认的范围键。"""
    papers = getattr(args, "papers", None) or []
    folders = getattr(args, "folders", None) or []
    questions = getattr(args, "questions", None) or []
    chosen = [part for part in (papers, folders, questions) if part]
    if len(chosen) > 1:
        raise CliError("一次只能指定 --paper、--folder、--question 其中一种。")
    if papers:
        paper_ids = [find_paper(client, str(paper))["id"] for paper in papers]
        return {"paper_ids": paper_ids}
    if folders:
        return {"tag_ids": [str(folder) for folder in folders]}
    if questions:
        if len(questions) != 1:
            raise CliError("单题分享必须且只能选择一道题目，不能按所属试卷打包。")
        return {"publication_ids": [resolve_publication_id(client, str(questions[0]))]}
    raise CliError("请用 --paper、--folder 或 --question 指定要分享的范围。")


def _share_fields(args) -> list[str]:
    raw = getattr(args, "share_fields", None) or []
    fields = [str(item).strip() for item in raw if str(item).strip()]
    invalid = [item for item in fields if item not in SHARE_FIELDS]
    if invalid:
        raise CliError(f"分享选项无效：{', '.join(invalid)}。可用：{', '.join(SHARE_FIELDS)}")
    return sorted(set(fields))


def cmd_community_session(client: Client, args) -> dict:
    """查看本机是否已授权连接资源社区账号（只读，不返回令牌）。"""
    query = urllib.parse.urlencode({"refresh": "1"})
    return client.get(f"/api/community/session?{query}")


def cmd_community_counts(client: Client, args) -> dict:
    """统计指定范围里已入库题目、草稿以及链接/署名/备注的数量（只读）。"""
    payload = _resolve_scope(client, args)
    return client.post("/api/backup/community-counts", payload)


def cmd_community_export(client: Client, args) -> dict:
    """把选定范围打成社区题包到本地目录（不上传、不公开）。"""
    scope = _resolve_scope(client, args)
    dest = getattr(args, "dest", None)
    if not dest:
        raise CliError("请用 --dest 指定题包保存目录。")
    dest_path = Path(dest).expanduser().resolve()
    if not dest_path.is_dir():
        raise CliError(f"指定的目录不存在：{dest}")
    payload: dict = {
        "directory": str(dest_path),
        "include_originals": bool(getattr(args, "include_originals", False)),
        "share_fields": _share_fields(args),
        **scope,
    }
    return client.post("/api/backup/community-export", payload)


def cmd_community_upload(client: Client, args) -> dict:
    """后台发起社区打包与上传；立即返回 task_id，用 community tasks 轮询进度。"""
    scope = _resolve_scope(client, args)
    title = str(getattr(args, "title", "") or "").strip()
    if len(title) < 2:
        raise CliError("请用 --title 填写题包标题（至少 2 个字）。")
    if not getattr(args, "confirm_rights", False):
        raise CliError("请用 --confirm-rights 明确确认你有权分发这份题包；版权由使用者本人确认，助手不代勾。")
    include_originals = bool(getattr(args, "include_originals", False))
    if include_originals and not getattr(args, "confirm_originals", False):
        raise CliError("附带原卷文件时，请同时用 --confirm-originals 确认原卷版权归属。")

    tags = [str(tag).strip() for tag in (getattr(args, "tags", None) or []) if str(tag).strip()]
    payload: dict = {
        "share_kind": "question" if "publication_ids" in scope else "collection",
        "title": title,
        "stage": str(getattr(args, "stage", "") or "高中").strip(),
        "subject": str(getattr(args, "subject", "") or "数学").strip(),
        "year": str(getattr(args, "year", "") or ""),
        "tags": tags,
        "originality": str(getattr(args, "originality", "compiled") or "compiled"),
        "price_yuan": str(getattr(args, "price_yuan", "0") or "0"),
        "description": str(getattr(args, "description", "") or "").strip(),
        "include_originals": include_originals,
        "include_onenote": bool(getattr(args, "include_onenote", False)),
        "share_fields": _share_fields(args),
        "rights_confirmed": True,
        "originals_confirmed": bool(getattr(args, "confirm_originals", False)),
        "source_label": str(getattr(args, "source_label", "") or "").strip(),
        "site_url": str(getattr(args, "site_url", "") or "").strip(),
        **scope,
    }
    return client.post("/api/backup/community-upload/start", payload)


def cmd_community_tasks(client: Client, args) -> dict:
    """查询进行中的上传任务与近期历史记录（只读）。"""
    return client.get("/api/backup/community-upload/tasks")


def cmd_community_cancel(client: Client, args) -> dict:
    """取消正在进行的上传任务。"""
    task_id = str(getattr(args, "task_id", "") or "").strip()
    if not task_id:
        raise CliError("请提供要取消的任务编号（tasks 返回的 task_id）。")
    return client.post(f"/api/backup/community-upload/{task_id}/cancel", {})


# ---------------------------------------------------------------- 文本输出


def show_community_session(result: dict) -> str:
    if not result.get("connected"):
        return "还没连接资源社区账号：请在软件里走社区授权登录，或先确认本机题有据已打开。"
    name = result.get("display_name") or result.get("username") or ""
    role = result.get("role") or ""
    site = result.get("site") or ""
    who = f"{name}（{role}）" if role else name
    return f"已连接社区账号：{who}".rstrip("：") + (f" · {site}" if site else "")


def show_community_counts(result: dict) -> str:
    published = result.get("published") or {}
    drafts = result.get("drafts") or {}
    pub_total = published.get("total", 0)
    draft_total = drafts.get("total", 0)
    parts = [f"已入库 {pub_total} 题"]
    if draft_total:
        parts.append(f"草稿 {draft_total} 道")
    extras = [("links", "链接"), ("display_name", "署名"), ("note", "备注")]
    tail = [f"{label} {published.get(key, 0)}" for key, label in extras if published.get(key)]
    if tail:
        parts.append("、".join(tail))
    return "可分享范围：" + "，".join(parts)


def show_community_export(result: dict) -> str:
    name = result.get("name") or result.get("file") or "社区题包"
    size = result.get("size")
    size_str = f"（{size / (1024 * 1024):.2f} MB）" if isinstance(size, (int, float)) else ""
    questions = result.get("questions", 0)
    line = f"本地打包完成：{name}{size_str}，共 {questions} 题"
    if result.get("include_originals"):
        line += "（含原卷）"
    path = result.get("file")
    if path:
        line += f"\n文件：{path}"
    return line


def show_community_upload(result: dict) -> str:
    task = result.get("task") or result
    status = task.get("status") or "running"
    percent = task.get("percent", 0)
    title = task.get("title") or ""
    line = f"上传任务已提交：{title}（{status}，{percent}%）"
    url = task.get("url")
    if url:
        line += f"\n链接：{url}"
    elif task.get("task_id"):
        line += f"\n任务编号：{task['task_id']}（用 community tasks 查看进度）"
    error = task.get("error")
    if error:
        line += f"\n出错：{error}"
    return line


def _task_line(task: dict) -> str:
    status = task.get("status") or ""
    percent = task.get("percent", 0)
    title = task.get("title") or "(无题包标题)"
    questions = task.get("questions", 0)
    url = task.get("url") or ""
    error = task.get("error") or ""
    parts = [f"[{status}] {title} {percent}% · {questions} 题"]
    if url:
        parts.append(url)
    if error:
        parts.append(f"出错：{error}")
    return "，".join(parts)


def show_community_tasks(result: dict) -> str:
    tasks = result.get("tasks") or []
    history = result.get("history") or []
    lines: list[str] = []
    if tasks:
        lines.append("进行中：")
        lines.extend(f"  {_task_line(task)}" for task in tasks)
    if history:
        lines.append("历史记录：")
        lines.extend(f"  {_task_line(item)}" for item in history)
    if not lines:
        return "还没有社区上传记录。"
    return "\n".join(lines)


def show_community_cancel(result: dict) -> str:
    task = result.get("task") or {}
    status = task.get("status") or ""
    return f"已处理取消请求：{task.get('title') or ''}（{status}）".strip("：")


# ---------------------------------------------------------------- 顶层分派

_COMMUNITY_HANDLERS: dict[str, Callable[..., dict[str, Any]]] = {
    "session": cmd_community_session,
    "counts": cmd_community_counts,
    "export": cmd_community_export,
    "upload": cmd_community_upload,
    "tasks": cmd_community_tasks,
    "cancel": cmd_community_cancel,
}

_COMMUNITY_SHOWERS: dict[str, Callable[..., str]] = {
    "session": show_community_session,
    "counts": show_community_counts,
    "export": show_community_export,
    "upload": show_community_upload,
    "tasks": show_community_tasks,
    "cancel": show_community_cancel,
}


def cmd_community(client: Client, args) -> dict:
    """顶层入口：按 community_command 分派到具体子命令。"""
    sub = getattr(args, "community_command", None)
    if sub not in _COMMUNITY_HANDLERS:
        raise CliError("请选择子命令：session / counts / export / upload / tasks / cancel")
    result = dict(_COMMUNITY_HANDLERS[sub](client, args))
    result["_cmd"] = sub
    return result


def show_community(result: dict) -> str:
    shower = _COMMUNITY_SHOWERS.get(result.get("_cmd"))
    cleaned = {key: value for key, value in result.items() if key != "_cmd"}
    if shower is None:
        return json.dumps(cleaned, ensure_ascii=False, indent=2)
    return shower(cleaned)
