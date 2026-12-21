"""局域网访问按需动态监听管理器。

默认状态下，桌面主服务只监听 ``127.0.0.1:<port>``，OS 内核层不暴露任何非回环端口。
仅当用户在「设置 → 局域网访问」主动开启开关时，才在已识别的真实局域网 / Tailscale
IPv4 网卡地址上启动独立 ``ThreadedWSGIServer``（跳过虚拟网卡，绝不监听 ``0.0.0.0``）；
开关关闭或进程退出时立即 ``shutdown()`` + ``server_close()`` 关闭全部监听套接字。
"""

from __future__ import annotations

import atexit
import logging
import os
import threading
from typing import Any

from django.conf import settings
from django.core.servers.basehttp import ThreadedWSGIServer, WSGIRequestHandler
from django.core.wsgi import get_wsgi_application

from . import lan_access

logger = logging.getLogger("core.lan_server")


class _QuietLanRequestHandler(WSGIRequestHandler):
    """复用 Django WSGIRequestHandler，但不把局域网探测刷进标准错误流。"""

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        logger.debug("LAN %s", format % args)


class _LanWSGIServer(ThreadedWSGIServer):
    """仅绑定单个具体 IPv4 地址的多线程 WSGI 服务。"""

    allow_reuse_address = False
    daemon_threads = True
    request_queue_size = 32


class _LanServerEntry:
    def __init__(self, ip: str, port: int, server: _LanWSGIServer, thread: threading.Thread) -> None:
        self.ip = ip
        self.port = port
        self.server = server
        self.thread = thread


_LOCK = threading.RLock()
_SERVERS: dict[str, _LanServerEntry] = {}
_LAST_ERRORS: dict[str, str] = {}
_LAST_PORT = 0
_ATEXIT_REGISTERED = False


def _dynamic_enabled(*, force: bool = False) -> bool:
    if force:
        return True
    if getattr(settings, "TESTING", False):
        return False
    if not getattr(settings, "LAN_ACCESS_ENABLED", True):
        return False
    return os.environ.get("QB_LAN_DYNAMIC", "").strip().lower() in {"1", "true", "yes", "on"}


def _ensure_atexit() -> None:
    global _ATEXIT_REGISTERED
    if _ATEXIT_REGISTERED:
        return
    atexit.register(stop)
    _ATEXIT_REGISTERED = True


def _close_entry(entry: _LanServerEntry) -> None:
    try:
        entry.server.shutdown()
    except OSError:
        logger.debug("LAN server shutdown skipped for %s:%s", entry.ip, entry.port, exc_info=True)
    try:
        entry.server.server_close()
    except OSError:
        logger.debug("LAN server close skipped for %s:%s", entry.ip, entry.port, exc_info=True)
    entry.thread.join(timeout=2.0)


def _target_addresses(*, bind_addresses: list[str] | None = None) -> list[str]:
    if bind_addresses is not None:
        seen: set[str] = set()
        result: list[str] = []
        for raw in bind_addresses:
            ip = str(raw or "").strip()
            if ip and ip not in seen:
                seen.add(ip)
                result.append(ip)
        return result
    return [entry["ip"] for entry in lan_access.lan_addresses()]


def status() -> dict[str, Any]:
    """返回当前动态局域网监听状态，供设置页与诊断使用。"""
    with _LOCK:
        active = [{"ip": entry.ip, "port": entry.port} for entry in sorted(_SERVERS.values(), key=lambda e: e.ip)]
        return {
            "active": bool(active),
            "port": _LAST_PORT if active else 0,
            "addresses": active,
            "errors": dict(_LAST_ERRORS),
        }


def stop() -> dict[str, Any]:
    """立即关闭所有非回环局域网监听套接字。"""
    with _LOCK:
        entries = list(_SERVERS.values())
        _SERVERS.clear()
        _LAST_ERRORS.clear()
    for entry in entries:
        _close_entry(entry)
    return status()


def sync(
    port: int, *, force: bool = False, bind_addresses: list[str] | None = None, wsgi_app: Any | None = None
) -> dict[str, Any]:
    """按当前局域网开关与网卡列表同步动态监听。

    - 若开关关闭或动态监听未启用：立即关闭所有非回环监听；
    - 若开关开启：仅监听指定/枚举到的局域网及 Tailscale IPv4，自动剔除失效 IP；
    - 单个网卡绑定失败（如端口冲突、网卡刚断开）仅记录错误，不拖垮本机主服务。
    """
    if not _dynamic_enabled(force=force):
        return status()
    try:
        safe_port = int(port or 0)
    except (TypeError, ValueError):
        safe_port = 0
    if not (0 < safe_port < 65536) or not lan_access.is_enabled():
        return stop()

    _ensure_atexit()
    targets = set(_target_addresses(bind_addresses=bind_addresses))
    to_close: list[_LanServerEntry] = []

    with _LOCK:
        global _LAST_PORT
        _LAST_PORT = safe_port
        _LAST_ERRORS.clear()
        for ip, entry in list(_SERVERS.items()):
            if ip not in targets or entry.port != safe_port:
                to_close.append(_SERVERS.pop(ip))

    for entry in to_close:
        _close_entry(entry)

    app = wsgi_app if wsgi_app is not None else get_wsgi_application()
    for ip in sorted(targets):
        with _LOCK:
            if ip in _SERVERS:
                continue
        try:
            server = _LanWSGIServer((ip, safe_port), _QuietLanRequestHandler)
            server.set_app(app)
            thread = threading.Thread(
                target=server.serve_forever,
                kwargs={"poll_interval": 0.25},
                name=f"qb-lan-{ip}:{safe_port}",
                daemon=True,
            )
            thread.start()
        except OSError as exc:
            logger.warning("局域网监听 %s:%s 启动失败：%s", ip, safe_port, exc)
            with _LOCK:
                _LAST_ERRORS[ip] = str(exc)
            continue
        with _LOCK:
            _SERVERS[ip] = _LanServerEntry(ip=ip, port=safe_port, server=server, thread=thread)
        logger.info("已开启局域网监听：http://%s:%s", ip, safe_port)

    return status()


def sync_if_enabled(port: int) -> dict[str, Any]:
    """启动时按已保存的开关状态异步恢复局域网监听。"""
    if not _dynamic_enabled() or not lan_access.is_enabled():
        return status()
    return sync(port)
