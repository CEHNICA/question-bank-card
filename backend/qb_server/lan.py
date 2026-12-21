"""局域网访问闸门（第一期）。

放在 ``MIDDLEWARE`` 最前面：除了本机回环请求，其他来源的每个请求都先过这里。

- Host 只认 IP 字面量、``localhost`` 与 ``*.ts.net``；来源只认私有网段（含 Tailscale）。
- 开关没开：一律 403（``/pair`` 静态页除外，它只是让手机看到一句人话）。
- 开关开着：``/pair`` 与 ``POST /api/lan/pair`` 免凭据；其余请求要带设备凭据
  （``Authorization: Bearer`` 或 HttpOnly cookie），凭据不对 → 401 ``{"unpaired": true}``。
- 凭据对了也只放行白名单里的静态资源与题库 / 组卷 / 导出 / 白板接口；设置、凭据、更新、
  备份、剪贴板、AI、白板伴学等本机专属接口一律 403。
- 同一来源连续失败 10 次封 10 分钟（配对接口自己另有 5 次换码）。

独立实现，设计参考 ChalkLee 0.7.0「远程访问」的公开说明，未使用其代码。
"""

from __future__ import annotations

import ipaddress
import re

from django.http import HttpResponse, JsonResponse

from core import lan_access

SOURCE_DENIED = "当前网络不允许访问题有据，请从本机题有据页面操作。"
HOST_DENIED = "当前地址不允许访问题有据，请用电脑上显示的局域网地址打开。"
DISABLED = "电脑端还没有开启局域网访问，请在电脑上打开 题有据 → 设置 → 局域网访问 开启。"
UNPAIRED = "请先用配对码连接电脑上的题有据。"
NOT_ALLOWED = "局域网访问只开放浏览题库、组卷、导出和受控白板访问；这项功能请在电脑上操作。"
LAN_READ_ONLY = "当前局域网访问为白板只读模式；如需在手机/平板上手写保存，请在电脑端「设置 → 局域网访问」开启手写协作。"
LAN_DELETE_FORBIDDEN = "删除白板仅限在电脑端操作，以保护已有演草记录。"

_DOMAIN_HOST = re.compile(r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$", re.IGNORECASE)
_LOCAL_HOSTNAMES = frozenset({"localhost", "testserver"})


def _json(payload: dict, status: int) -> JsonResponse:
    response = JsonResponse(payload, status=status)
    response["Cache-Control"] = "private, no-store"
    return response


def _notice_page(title: str, message: str, status: int) -> HttpResponse:
    """给手机浏览器直接打开页面时看的简短说明页。"""
    body = (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"<title>{title}</title>"
        "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f7fa;"
        "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#1f2937}"
        "main{max-width:22rem;margin:1rem;padding:1.75rem 1.5rem;border-radius:1rem;background:#fff;"
        "box-shadow:0 10px 30px rgb(15 23 42 / 0.08);text-align:center}"
        "h1{margin:0 0 .75rem;font-size:1.2rem}p{margin:0;line-height:1.7;color:#475569;font-size:.95rem}</style>"
        f"</head><body><main><h1>{title}</h1><p>{message}</p></main></body></html>"
    )
    response = HttpResponse(body, status=status, content_type="text/html; charset=utf-8")
    response["Cache-Control"] = "private, no-store"
    return response


def _loopback_host_verdict(raw_host: str) -> str:
    """本机请求的 Host 把关（防 DNS 重绑定）。

    返回 ``ok``：本机地址 / localhost / 测试客户端；``reject``：写着合法域名的
    Host（以前由 Django 的 ALLOWED_HOSTS 拦，现在 ALLOWED_HOSTS 放宽了，这里补上）；
    ``pass``：语法就不对的 Host，交给 Django 照旧报 400。
    """
    host = (raw_host or "").strip().lower()
    if not host or host in _LOCAL_HOSTNAMES:
        return "ok"
    name, port = host, None
    if host.startswith("["):
        end = host.find("]")
        if end < 0:
            return "pass"
        name, rest = host[1:end], host[end + 1 :]
        if rest:
            if not rest.startswith(":"):
                return "pass"
            port = rest[1:]
    elif host.count(":") == 1:
        name, port = host.split(":", 1)
    elif host.count(":") > 1:
        return "pass"
    if port is not None:
        if not port.isdigit() or not 0 < int(port) < 65536:
            return "pass"
    if name in _LOCAL_HOSTNAMES:
        return "ok"
    try:
        parsed = ipaddress.ip_address(name)
    except ValueError:
        return "reject" if _DOMAIN_HOST.match(name) else "pass"
    return "ok" if parsed.is_loopback or parsed.is_unspecified else "reject"


_ARCHIVE_API_RE = re.compile(r"^/api/whiteboards/(?:archive/|[^/]+/archive(?:/|$))")


def _token_from(request) -> str:
    header = request.headers.get("Authorization") or ""
    if header[:7].lower() == "bearer ":
        candidate = header[7:].strip()
        if candidate:
            return candidate
    return request.COOKIES.get(lan_access.DEVICE_COOKIE) or ""


class LanAccessMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        remote = (request.META.get("REMOTE_ADDR") or "").strip()
        if lan_access.is_loopback(remote):
            if _loopback_host_verdict(request.META.get("HTTP_HOST") or "") == "reject":
                return _json({"error": HOST_DENIED}, 403)
            return self.get_response(request)

        # 先看来源：公网地址一律按「请从本机操作」回绝，不泄露任何关于本机配置的信息
        if not lan_access.is_allowed_source(remote):
            return _json({"error": SOURCE_DENIED}, 403)
        if not lan_access.host_is_allowed(request.META.get("HTTP_HOST") or ""):
            return _json({"error": HOST_DENIED}, 403)

        path = request.path_info or "/"
        method = (request.method or "GET").upper()
        if lan_access.is_public(method, path):
            return self.get_response(request)

        is_api = path.startswith("/api/")
        is_page = method in {"GET", "HEAD"} and not is_api
        if not lan_access.is_enabled():
            if is_page:
                return _notice_page("局域网访问未开启", DISABLED, 403)
            return _json({"error": DISABLED}, 403)

        wait = lan_access.throttle_wait(remote)
        if wait:
            response = _json({"error": f"尝试次数过多，请 {wait} 秒后再试。", "retry_after": wait}, 429)
            response["Retry-After"] = str(wait)
            return response

        token = _token_from(request)
        device = lan_access.authenticate(token) if token else None
        if device is None:
            if token:
                lan_access.note_failure(remote)
            if is_page:
                response = HttpResponse(status=302)
                response["Location"] = "/pair"
                response["Cache-Control"] = "private, no-store"
                return response
            return _json({"unpaired": True, "error": UNPAIRED}, 401)

        write_enabled = lan_access.is_whiteboard_write_enabled()
        if not lan_access.request_allowed(method, path, whiteboard_write=write_enabled):
            if path.startswith("/api/ui/") or _ARCHIVE_API_RE.match(path):
                # 界面桥与思考档案只给本机使用：返回 code=local_only，让前端立即停止重试。
                return _json({"error": "该功能仅限本机使用。", "code": "local_only"}, 403)
            if lan_access.is_whiteboard_delete_path(method, path):
                return _json({"error": LAN_DELETE_FORBIDDEN, "code": "lan_delete_forbidden"}, 403)
            if lan_access.is_whiteboard_write_path(method, path) and not write_enabled:
                return _json({"error": LAN_READ_ONLY, "code": "lan_read_only"}, 403)
            return _json({"error": NOT_ALLOWED}, 403)

        request.lan_device = device
        return self.get_response(request)
