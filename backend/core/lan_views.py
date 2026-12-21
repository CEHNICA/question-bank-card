"""局域网访问接口：设置页（仅本机）与配对（局域网设备）。

- ``GET  /api/lan/settings``             仅本机：开关状态、地址 + 二维码、配对码、设备列表
- ``POST /api/lan/enable``               仅本机：打开开关并生成配对码
- ``POST /api/lan/disable``              仅本机：关闭开关（设备保留）
- ``POST /api/lan/pairing-code``         仅本机：手动换一个配对码
- ``POST /api/lan/devices/<id>/remove``  仅本机：移除一台已配对设备
- ``POST /api/lan/pair``                 局域网：用 6 位配对码换设备凭据（写 HttpOnly cookie）
- ``GET  /api/lan/device``               局域网设备：确认自己还连着、叫什么名字
"""

from __future__ import annotations

import os
from functools import lru_cache

from django.http import HttpResponseNotAllowed, JsonResponse

from . import lan_access, lan_server


def _no_store(response):
    response["Cache-Control"] = "private, no-store"
    return response


def _error(message: str, status: int, **extra):
    return _no_store(JsonResponse({"error": message, **extra}, status=status))


def _local_only(request):
    """设置类操作只认本机回环地址（中间件也会拦，这是第二道锁）。"""
    if request.META.get("REMOTE_ADDR") not in {"127.0.0.1", "::1"}:
        return _error("请从本机题有据设置页操作。", 403)
    return None


@lru_cache(maxsize=32)
def _qr_svg(text: str) -> str:
    """把配对链接画成内嵌 SVG 二维码（segno，纯 Python）。"""
    try:
        import segno
    except Exception:  # noqa: BLE001 - 没装 segno 时不给二维码，地址和配对码照样能用
        return ""
    try:
        return segno.make(text, error="m").svg_inline(scale=5, border=2, dark="#111827", light="#ffffff", omitsize=True)
    except Exception:  # noqa: BLE001
        return ""


def _port(request) -> str:
    """优先从 Host 头里取端口，没有再退回 get_port()（测试环境 SERVER_PORT 常是 80）。"""
    host = (request.META.get("HTTP_HOST") or "").strip()
    if host.startswith("["):
        rest = host.split("]", 1)[1] if "]" in host else ""
        if rest.startswith(":") and rest[1:].isdigit():
            return rest[1:]
    elif host.count(":") == 1 and host.split(":", 1)[1].isdigit():
        return host.split(":", 1)[1]
    try:
        return str(request.get_port() or "")
    except Exception:  # noqa: BLE001
        return ""


def _address_payload(request, pairing) -> list[dict]:
    port = _port(request)
    suffix = "" if port in {"", "80"} else f":{port}"
    code = (pairing or {}).get("code") or ""
    entries = []
    for entry in lan_access.lan_addresses():
        url = f"http://{entry['ip']}{suffix}/pair"
        # 配对码放在 # 后面：不发给服务器，扫码后页面直接填好，也少一步手输
        qr_target = f"{url}#{code}" if code else url
        entries.append({**entry, "url": url, "qr": _qr_svg(qr_target)})
    return entries


def _resolve_listen_port(request) -> int:
    raw = (os.environ.get("QB_SERVER_PORT") or "").strip() or _port(request)
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return 0
    return value if 0 < value < 65536 else 0


def _settings_payload(request) -> dict:
    payload = lan_access.describe_settings()
    payload["addresses"] = _address_payload(request, payload.get("pairing"))
    payload["listening"] = lan_server.status()
    return payload


def settings_view(request):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    rejected = _local_only(request)
    if rejected:
        return rejected
    if lan_access.is_enabled():
        lan_server.sync(_resolve_listen_port(request))
    return _no_store(JsonResponse(_settings_payload(request)))


def _mutation_guard(request):
    """本机改动：带 X-QB-Request 的 JSON 请求 + 回环地址。"""
    rejected = _local_only(request)
    if rejected:
        return rejected
    if request.headers.get("X-QB-Request") != "1":
        return _error("请求需从题库页面发起", 403)
    if request.content_type != "application/json":
        return _error("请求格式不正确", 415)
    return None


def enable_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _mutation_guard(request)
    if rejected:
        return rejected
    lan_access.enable()
    lan_server.sync(_resolve_listen_port(request))
    return _no_store(JsonResponse(_settings_payload(request)))


def disable_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _mutation_guard(request)
    if rejected:
        return rejected
    lan_access.disable()
    lan_server.stop()
    return _no_store(JsonResponse(_settings_payload(request)))


def whiteboard_write_view(request):
    """仅本机：切换是否允许局域网已配对设备新建并修改本设备创建的白板。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _mutation_guard(request)
    if rejected:
        return rejected
    from .views import _body

    payload = _body(request, limit=1_000)
    if not isinstance(payload, dict) or not isinstance(payload.get("enabled"), bool):
        return _error("请明确指定是否开启手写协作。", 400)
    lan_access.set_whiteboard_write(payload["enabled"])
    return _no_store(JsonResponse(_settings_payload(request)))


def pairing_code_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _mutation_guard(request)
    if rejected:
        return rejected
    try:
        lan_access.refresh_pairing_code()
    except lan_access.LanError as error:
        return _error(error.message, error.status)
    return _no_store(JsonResponse(_settings_payload(request)))


def device_remove_view(request, device_id: str):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _mutation_guard(request)
    if rejected:
        return rejected
    lan_access.revoke_device(device_id)
    return _no_store(JsonResponse(_settings_payload(request)))


def pair_view(request):
    """手机端提交配对码。只认 JSON + X-QB-Request（跨站表单进不来）。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if request.headers.get("X-QB-Request") != "1":
        return _error("请求需从配对页面发起", 403)
    if request.content_type != "application/json":
        return _error("请求格式不正确", 415)
    from .views import _body

    payload = _body(request, limit=4_000)
    if payload is None:
        return _error("请求内容不正确", 400)
    remote = (request.META.get("REMOTE_ADDR") or "").strip()
    try:
        result = lan_access.pair(
            payload.get("code"), payload.get("name", ""), ip=remote, user_agent=request.headers.get("User-Agent", "")
        )
    except lan_access.LanError as error:
        response = _error(error.message, error.status, **error.extra)
        if error.retry_after:
            response["Retry-After"] = str(int(error.retry_after))
        return response
    response = JsonResponse(result)
    response["Cache-Control"] = "private, no-store"
    response.set_cookie(
        lan_access.DEVICE_COOKIE,
        result["token"],
        max_age=lan_access.COOKIE_MAX_AGE,
        path="/",
        httponly=True,
        samesite="Lax",
    )
    return response


def device_view(request):
    """局域网设备自检：带着 cookie / Bearer 来，问「我还连着吗」。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    device = getattr(request, "lan_device", None)
    if not device:
        return _error("还没有配对这台设备。", 401, unpaired=True)
    return _no_store(
        JsonResponse(
            {"device": device, "enabled": True, "whiteboardWriteEnabled": lan_access.is_whiteboard_write_enabled()}
        )
    )
