"""In-process bridge for the page's semantic UI snapshot (read-only first step).

The page owns the DOM, so only the page can answer "what does the screen look
like right now".  This module is the mailbox between that page and the local
CLI/MCP client: it keeps the latest snapshot per tab, delivers snapshot/watch
commands through a long poll, and never touches the database.

Nothing here is persisted.  A restart simply makes the page register again.
"""

from __future__ import annotations

import copy
import json
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import Any

SCHEMA = "qb-ui/1"
BRIDGE_VERSION = 1
MAX_SNAPSHOT_BYTES = 512_000
MAX_COMMAND_BYTES = 32_000
TAB_TTL_SECONDS = 180.0
LEAVING_GRACE_SECONDS = 8.0
WATCH_SECONDS = 120.0
SNAPSHOT_FRESH_SECONDS = 2.0
COMMAND_TIMEOUT_SECONDS = 8.0
MAX_PENDING_COMMANDS = 16
MAX_TREE_NODES = 2000
MAX_RECENT_EVENTS = 80

_SECRET_KEY_RE = None


def _secret_key_re():
    global _SECRET_KEY_RE
    if _SECRET_KEY_RE is None:
        import re

        _SECRET_KEY_RE = re.compile(r"(api[_-]?key|secret|token|password|passwd|credential|密钥)", re.I)
    return _SECRET_KEY_RE


class UiBridgeError(Exception):
    """A user-facing bridge error with an HTTP status and a stable code."""

    def __init__(self, message: str, status: int = 400, code: str = "bad_request"):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code


@dataclass
class PendingCommand:
    command_id: str
    action: str
    payload: dict
    created_at: float
    deadline: float
    done: bool = False
    ok: bool = False
    error: str = ""
    result: Any = None
    revision: int | None = None
    snapshot: dict | None = None

    def to_wire(self) -> dict:
        return {"command_id": self.command_id, "action": self.action, "payload": self.payload}


@dataclass
class Tab:
    tab_id: str
    bridge_version: int = BRIDGE_VERSION
    url: str = ""
    title: str = ""
    kind: str = ""
    ready: bool = False
    viewport: dict = field(default_factory=dict)
    revision: int = 0
    snapshot: dict | None = None
    registered_at: float = 0.0
    updated_at: float = 0.0
    updated_wall: str = ""
    last_seen: float = 0.0
    focus_at: float = 0.0
    watcher_until: float = 0.0
    leaving_at: float = 0.0
    presence: dict = field(default_factory=dict)
    commands: deque[PendingCommand] = field(default_factory=deque)
    inflight: dict[str, PendingCommand] = field(default_factory=dict)

    def watching(self, now: float | None = None) -> bool:
        return bool(self.watcher_until and self.watcher_until > (now or time.monotonic()))


_LOCK = threading.RLock()
_COND = threading.Condition(_LOCK)
_TABS: dict[str, Tab] = {}


def reset_for_tests() -> None:
    """Test helper: drop every tab and wake any waiting request."""
    with _COND:
        _TABS.clear()
        _COND.notify_all()


def _now() -> float:
    return time.monotonic()


def _wall_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


def _text(value: Any, limit: int = 300) -> str:
    if value is None:
        return ""
    text = " ".join(str(value).replace("\x00", " ").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _token(value: Any, field_name: str, *, limit: int = 80) -> str:
    text = _text(value, limit)
    if not text:
        raise UiBridgeError(f"缺少 {field_name}", 400, "bad_request")
    return text


def _int(value: Any, field_name: str, *, minimum: int = 0, maximum: int = 10**9) -> int:
    if isinstance(value, bool):
        raise UiBridgeError(f"{field_name} 必须是整数", 400, "bad_request")
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise UiBridgeError(f"{field_name} 必须是整数", 400, "bad_request") from None
    if number < minimum or number > maximum:
        raise UiBridgeError(f"{field_name} 超出范围", 400, "bad_request")
    return number


def _prune_locked(now: float | None = None) -> None:
    """Drop tabs that have not checked in for a while, and expire commands."""
    moment = now or _now()
    for tab_id, tab in list(_TABS.items()):
        if tab.leaving_at and moment > tab.leaving_at + LEAVING_GRACE_SECONDS:
            _TABS.pop(tab_id, None)
            continue
        stale = moment - tab.last_seen > TAB_TTL_SECONDS and moment - tab.registered_at > TAB_TTL_SECONDS
        if stale:
            _TABS.pop(tab_id, None)
            continue
        for command in list(tab.commands):
            if command.deadline <= moment:
                tab.commands.remove(command)
        for _command_id, command in list(tab.inflight.items()):
            if command.deadline <= moment and not command.done:
                command.done = True
                command.ok = False
                command.error = "页面没有在时限内执行这条命令"
        _trim_commands(tab)


def _trim_commands(tab: Tab) -> None:
    while len(tab.commands) > MAX_PENDING_COMMANDS:
        tab.commands.popleft()
    while len(tab.inflight) > MAX_PENDING_COMMANDS:
        oldest = min(tab.inflight.values(), key=lambda item: item.created_at)
        if oldest.done:
            tab.inflight.pop(oldest.command_id, None)
            continue
        oldest.done = True
        oldest.ok = False
        oldest.error = "等待中的命令过多，已丢弃"
        tab.inflight.pop(oldest.command_id, None)


def _register_tab_locked(payload: dict) -> Tab:
    now = _now()
    tab_id = _token(payload.get("tab_id"), "tab_id", limit=80)
    tab = _TABS.get(tab_id)
    if tab is None:
        tab = Tab(tab_id=tab_id, registered_at=now)
    tab.bridge_version = _int(payload.get("bridge_version", BRIDGE_VERSION), "bridge_version", minimum=1)
    tab.url = _text(payload.get("url"), 2000)
    tab.title = _text(payload.get("title"), 300)
    tab.kind = _text(payload.get("kind"), 60)
    viewport = payload.get("viewport")
    tab.viewport = copy.deepcopy(viewport) if isinstance(viewport, dict) else {}
    tab.ready = bool(payload.get("ready"))
    tab.last_seen = now
    tab.focus_at = now
    tab.leaving_at = 0.0
    tab.presence = {}
    if tab.updated_at == 0.0:
        tab.updated_at = now
        tab.updated_wall = _wall_iso()
    _TABS[tab_id] = tab
    return tab


def register_page(payload: dict) -> dict:
    with _COND:
        _prune_locked()
        tab = _register_tab_locked(payload)
        _COND.notify_all()
        return {
            "ok": True,
            "tab_id": tab.tab_id,
            "bridge_version": BRIDGE_VERSION,
            "schema": SCHEMA,
            "server_time": _wall_iso(),
        }


def _clean_value(value: Any, *, depth: int = 0, key: str = "") -> Any:
    """Strip secrets and cap strings/containers; never mutate the caller's object."""
    if depth > 30:
        return "…"
    if isinstance(value, str):
        masked = _secret_key_re().search(key) is not None
        if masked and not key.lower().endswith("_id"):
            return "••••"
        text = value.replace("\x00", " ")
        limit = 2000 if key in {"text", "stem", "content"} else 500
        return text if len(text) <= limit else text[: limit - 1] + "…"
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    if isinstance(value, list):
        return [_clean_value(item, depth=depth + 1, key=key) for item in value[:200]]
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for index, (child_key, child_value) in enumerate(value.items()):
            if index >= 80:
                result["…"] = "另有更多字段"
                break
            if not isinstance(child_key, str):
                continue
            result[child_key] = _clean_value(child_value, depth=depth + 1, key=child_key)
        return result
    return _text(value, 300)


def _clean_node(node: Any, depth: int = 0) -> dict | None:
    if not isinstance(node, dict) or depth > 30:
        return None
    result = _clean_value(node) or {}
    if not isinstance(result, dict):
        return None
    secret = bool(result.get("secret"))
    input_type = str(result.get("input_type") or "").lower()
    name = str(result.get("name") or "")
    role = str(result.get("role") or "")
    # “获取密钥”“免密钥”这类按钮名字里带密钥，但它不是密钥字段。
    name_is_secret_field = role in {"textbox", "searchbox"} and _secret_key_re().search(name)
    if secret or input_type == "password" or name_is_secret_field:
        if "value" in result:
            result["value"] = "••••"
        if result.get("text"):
            result["text"] = ""
        result["secret"] = True
    children = result.get("children")
    if not isinstance(children, list):
        result["children"] = []
        return result
    cleaned = []
    for child in children[:400]:
        item = _clean_node(child, depth + 1)
        if item is not None:
            cleaned.append(item)
    result["children"] = cleaned
    return result


def sanitize_snapshot(snapshot: dict) -> dict:
    """Defence in depth: the page masks secrets, the server masks them again."""
    result = _clean_value(snapshot)
    if not isinstance(result, dict):
        raise UiBridgeError("界面快照格式不正确", 400, "bad_snapshot")
    tree = result.get("tree")
    if isinstance(tree, dict):
        result["tree"] = [_clean_node(tree)]
    elif isinstance(tree, list):
        result["tree"] = [item for node in tree[:MAX_TREE_NODES] if (item := _clean_node(node)) is not None]
    else:
        result["tree"] = []
    hidden = result.get("hidden")
    result["hidden"] = [item for node in (hidden or [])[:40] if (item := _clean_node(node)) is not None]
    for key in ("dialogs", "notices", "errors"):
        value = result.get(key)
        result[key] = value[:40] if isinstance(value, list) else []
    recent = result.get("recent")
    result["recent"] = recent[-MAX_RECENT_EVENTS:] if isinstance(recent, list) else []
    if not isinstance(result.get("context"), dict):
        result["context"] = {}
    stats = result.get("stats")
    if not isinstance(stats, dict):
        stats = {}
    result["stats"] = {
        "nodes": _int(stats.get("nodes") or 0, "stats.nodes", maximum=MAX_TREE_NODES),
        "actions": _int(stats.get("actions") or 0, "stats.actions", maximum=MAX_TREE_NODES),
        "truncated": bool(stats.get("truncated")),
        "omitted": _int(stats.get("omitted") or 0, "stats.omitted", maximum=10**6),
    }
    page = result.get("page")
    result["page"] = page if isinstance(page, dict) else {}
    result["schema"] = _text(result.get("schema") or SCHEMA, 40)
    result["revision"] = _int(result.get("revision", 0), "revision")
    result["generated_at"] = _text(result.get("generated_at") or _wall_iso(), 60)
    return result


def _apply_snapshot_locked(tab: Tab, snapshot: dict, revision: int | None = None) -> None:
    incoming = _int(revision if revision is not None else snapshot.get("revision", 0), "revision")
    # A slower background push must not overwrite a newer frame.
    if tab.snapshot is not None and incoming < tab.revision:
        return
    clean = sanitize_snapshot(snapshot)
    tab.snapshot = clean
    tab.revision = incoming
    tab.updated_at = _now()
    tab.updated_wall = _wall_iso()
    page = clean.get("page") or {}
    tab.url = _text(page.get("url") or tab.url, 2000)
    tab.title = _text(page.get("title") or tab.title, 300)
    tab.kind = _text(page.get("kind") or tab.kind, 60)
    tab.ready = bool(page.get("ready", tab.ready))
    if isinstance(page.get("viewport"), dict):
        tab.viewport = page["viewport"]
    _COND.notify_all()


def page_state(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise UiBridgeError("界面快照格式不正确", 400, "bad_snapshot")
    tab_id = _token(payload.get("tab_id"), "tab_id", limit=80)
    snapshot = payload.get("snapshot")
    if not isinstance(snapshot, dict):
        raise UiBridgeError("界面快照格式不正确", 400, "bad_snapshot")
    try:
        size = len(json.dumps(snapshot, ensure_ascii=False).encode("utf-8"))
    except (TypeError, ValueError):
        raise UiBridgeError("界面快照无法序列化", 400, "bad_snapshot") from None
    if size > MAX_SNAPSHOT_BYTES:
        raise UiBridgeError(
            f"界面快照太大（{size} 字节，上限 {MAX_SNAPSHOT_BYTES}）。请改用摘要模式。", 413, "snapshot_too_large"
        )
    revision = _int(payload.get("revision", snapshot.get("revision", 0)), "revision")
    with _COND:
        _prune_locked()
        tab = _TABS.get(tab_id)
        if tab is None:
            raise UiBridgeError("页面尚未注册，请刷新窗口后重试。", 409, "unknown_tab")
        tab.last_seen = _now()
        _apply_snapshot_locked(tab, snapshot, revision)
        return {"ok": True, "revision": tab.revision}


def page_result(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise UiBridgeError("命令结果格式不正确", 400, "bad_result")
    tab_id = _token(payload.get("tab_id"), "tab_id", limit=80)
    command_id = _text(payload.get("command_id"), 80)
    with _COND:
        tab = _TABS.get(tab_id)
        if tab is None:
            raise UiBridgeError("页面尚未注册，请刷新窗口后重试。", 409, "unknown_tab")
        tab.last_seen = _now()
        command = tab.inflight.pop(command_id, None)
        snapshot = payload.get("snapshot")
        if isinstance(snapshot, dict):
            _apply_snapshot_locked(tab, snapshot, payload.get("revision"))
        if command is not None:
            command.done = True
            command.ok = bool(payload.get("ok"))
            command.error = _text(payload.get("error"), 500)
            command.result = _clean_value(payload.get("result"))
            command.revision = tab.revision
            command.snapshot = tab.snapshot
            _COND.notify_all()
        return {"ok": True, "revision": tab.revision}


def page_leave(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise UiBridgeError("请求格式不正确", 400, "bad_request")
    tab_id = _text(payload.get("tab_id"), 80)
    with _COND:
        tab = _TABS.get(tab_id)
        if tab is not None:
            tab.leaving_at = _now()
            tab.last_seen = _now()
            _COND.notify_all()
        return {"ok": True}


def _select_tab_locked(tab_id: str | None = None) -> Tab:
    _prune_locked()
    if tab_id:
        tab = _TABS.get(tab_id)
        if tab is None:
            raise UiBridgeError(f"找不到界面标签页 {tab_id}", 404, "unknown_tab")
        return tab
    candidates = [tab for tab in _TABS.values() if tab.snapshot is not None]
    if not candidates:
        raise UiBridgeError("软件窗口还没把界面报上来。请打开题有据窗口后再试。", 409, "no_page")
    candidates.sort(key=lambda item: (item.focus_at, item.updated_at), reverse=True)
    return candidates[0]


def _set_presence_locked(tab: Tab, kind: str, focus: str = "", revision: int | None = None) -> None:
    """Tell the page that an agent is looking, so it can show a small reaction."""
    tab.presence = {
        "id": uuid.uuid4().hex,
        "kind": kind,
        "focus": _text(focus, 40),
        "revision": tab.revision if revision is None else revision,
        "at": _wall_iso(),
        "ts": _now(),
    }
    _COND.notify_all()


def _enqueue_locked(tab: Tab, action: str, payload: dict | None = None) -> PendingCommand:
    now = _now()
    command = PendingCommand(
        command_id=uuid.uuid4().hex,
        action=action,
        payload=payload or {},
        created_at=now,
        deadline=now + COMMAND_TIMEOUT_SECONDS,
    )
    tab.commands.append(command)
    _trim_commands(tab)
    _COND.notify_all()
    return command


def _watch_locked(tab: Tab) -> None:
    tab.watcher_until = max(tab.watcher_until, _now() + WATCH_SECONDS)
    if not any(command.action == "watch" for command in tab.commands) and not any(
        command.action == "watch" for command in tab.inflight.values()
    ):
        _enqueue_locked(tab, "watch", {"seconds": int(WATCH_SECONDS)})


def page_poll(tab_id: str, wait_seconds: float = 20.0) -> dict:
    tab_id = _token(tab_id, "tab_id", limit=80)
    wait_seconds = max(0.0, min(float(wait_seconds or 0), 20.0))
    with _COND:
        tab = _TABS.get(tab_id)
        if tab is None:
            raise UiBridgeError("页面尚未注册，请刷新窗口后重试。", 409, "unknown_tab")
        deadline = _now() + wait_seconds
        tab.last_seen = _now()
        presence_id = tab.presence.get("id")
        while not tab.commands and tab.presence.get("id") == presence_id and _now() < deadline:
            _COND.wait(min(5.0, max(0.05, deadline - _now())))
            tab.last_seen = _now()
            _prune_locked()
        command = None
        while tab.commands:
            candidate = tab.commands.popleft()
            if candidate.deadline <= _now():
                continue
            tab.inflight[candidate.command_id] = candidate
            command = candidate
            break
        presence = None
        if tab.presence and _now() - tab.presence.get("ts", 0) < 8.0:
            presence = {key: tab.presence[key] for key in ("id", "kind", "focus", "revision", "at")}
        return {
            "ok": True,
            "commands": [command.to_wire()] if command is not None else [],
            "presence": presence,
            "watch_until": max(0.0, tab.watcher_until - _now()),
            "server_time": _wall_iso(),
        }


def agent_state(
    *,
    tab_id: str | None = None,
    detail: str = "summary",
    focus: str = "",
    wait_seconds: float = 0.0,
    include_snapshot: bool = False,
) -> dict:
    from . import ui_bridge_text

    snapshot = None
    meta: dict[str, Any] = {}
    with _COND:
        tab = _select_tab_locked(tab_id)
        _watch_locked(tab)
        _set_presence_locked(tab, "look", focus, tab.revision)
        now = _now()
        needs_refresh = tab.snapshot is None or now - tab.updated_at > SNAPSHOT_FRESH_SECONDS
        stale = False
        if needs_refresh:
            command = _enqueue_locked(tab, "snapshot", {"detail": detail})
            deadline = now + max(0.8, min(float(wait_seconds or 0) or 2.0, 2.5))
            while not command.done and _now() < deadline:
                _COND.wait(min(0.5, max(0.05, deadline - _now())))
            if command.done and command.ok and command.snapshot is not None:
                snapshot = command.snapshot
            else:
                stale = True
        snapshot = snapshot or tab.snapshot
        if snapshot is None:
            raise UiBridgeError(
                "页面没有回应界面快照请求。窗口可能正在加载、卡住，或停在系统对话框里。", 409, "page_stale"
            )
        meta = _tab_meta_locked(tab)
        meta["stale"] = bool(stale or tab.snapshot is None or now - tab.updated_at > 10.0)
    text = ui_bridge_text.render(snapshot, detail=detail, focus=focus)
    result = {"text": text, "meta": meta, "snapshot": snapshot if include_snapshot else None}
    if not include_snapshot:
        result.pop("snapshot", None)
    return result


def agent_wait(
    *, tab_id: str | None = None, since: int = 0, timeout: float = 20.0, include_snapshot: bool = False
) -> dict:
    from . import ui_bridge_text

    timeout = max(0.1, min(float(timeout or 0), 25.0))
    with _COND:
        tab = _select_tab_locked(tab_id)
        _watch_locked(tab)
        _set_presence_locked(tab, "watch", "", tab.revision)
        deadline = _now() + timeout
        while tab.revision <= since and _now() < deadline and tab.snapshot is not None:
            _COND.wait(min(1.0, max(0.05, deadline - _now())))
        changed = tab.revision > since
        snapshot = tab.snapshot
        if snapshot is None:
            raise UiBridgeError("页面还没有报上界面快照。", 409, "no_page")
        meta = _tab_meta_locked(tab)
        meta["changed"] = changed
    text = ui_bridge_text.render(snapshot, detail="summary")
    result = {"changed": changed, "text": text, "meta": meta, "snapshot": snapshot if include_snapshot else None}
    if not include_snapshot:
        result.pop("snapshot")
    return result


def agent_history(*, tab_id: str | None = None, limit: int = 30) -> dict:
    limit = max(1, min(int(limit or 30), 100))
    with _COND:
        tab = _select_tab_locked(tab_id)
        snapshot = tab.snapshot or {}
        meta = _tab_meta_locked(tab)
    raw_recent = snapshot.get("recent")
    recent: list = raw_recent if isinstance(raw_recent, list) else []
    raw_errors = snapshot.get("errors")
    errors: list = raw_errors if isinstance(raw_errors, list) else []
    raw_notices = snapshot.get("notices")
    notices: list = raw_notices if isinstance(raw_notices, list) else []
    return {"meta": meta, "recent": recent[-limit:], "errors": errors[-limit:], "notices": notices[-limit:]}


def tabs_status() -> dict:
    with _COND:
        _prune_locked()
        now = _now()
        items = []
        for tab in _TABS.values():
            item = _tab_meta_locked(tab)
            item.update(
                {
                    "watching": tab.watching(now),
                    "leaving": bool(tab.leaving_at and now - tab.leaving_at < LEAVING_GRACE_SECONDS),
                    "age_seconds": round(max(0.0, now - tab.registered_at), 1),
                }
            )
            items.append(item)
        items.sort(key=lambda row: row.get("updated_at", ""), reverse=True)
        return {"tabs": items, "bridge_version": BRIDGE_VERSION, "schema": SCHEMA}


def _tab_meta_locked(tab: Tab) -> dict:
    snapshot = tab.snapshot or {}
    raw_page = snapshot.get("page")
    page: dict = raw_page if isinstance(raw_page, dict) else {}
    raw_viewport = page.get("viewport")
    viewport = raw_viewport if isinstance(raw_viewport, dict) else tab.viewport
    raw_stats = snapshot.get("stats")
    stats: dict = raw_stats if isinstance(raw_stats, dict) else {}
    return {
        "tab_id": tab.tab_id,
        "url": tab.url,
        "title": tab.title,
        "kind": tab.kind,
        "ready": bool(page.get("ready", tab.ready)),
        "revision": tab.revision,
        "bridge_version": tab.bridge_version,
        "updated_at": tab.updated_wall,
        "age_seconds": round(max(0.0, _now() - tab.updated_at), 1) if tab.updated_at else None,
        "last_seen_seconds": round(max(0.0, _now() - tab.last_seen), 1) if tab.last_seen else None,
        "viewport": viewport,
        "actions": stats.get("actions", 0),
        "nodes": stats.get("nodes", 0),
        "truncated": bool(stats.get("truncated")),
    }
