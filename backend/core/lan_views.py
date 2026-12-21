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

import io
import json
import os
import re
import shutil
import threading
import time
import uuid
from collections import deque
from functools import lru_cache

import requests
from django.conf import settings
from django.core.files.uploadedfile import SimpleUploadedFile
from django.http import HttpResponse, HttpResponseNotAllowed, JsonResponse
from django.utils import timezone
from PIL import Image, ImageOps

from . import lan_access, lan_server, plugins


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
    payload["tutorAvailable"] = _tutor_available()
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
            {
                "device": device,
                "enabled": True,
                "whiteboardWriteEnabled": lan_access.is_whiteboard_write_enabled(),
                "tutorAvailable": _tutor_available(),
                "tutorEnabled": lan_access.is_tutor_enabled(),
                "photoEnabled": lan_access.is_photo_enabled(),
            }
        )
    )


def _tutor_available() -> bool:
    return plugins.is_companion_enabled() and plugins.is_plugin_installed(plugins.PLUGIN_COMPANION)


def tutor_access_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _mutation_guard(request)
    if rejected:
        return rejected
    from .views import _body

    payload = _body(request, limit=1000) or {}
    if not isinstance(payload.get("enabled"), bool):
        return _error("请明确指定是否允许使用伴学助手。", 400)
    if payload["enabled"] and (not lan_access.is_enabled() or not _tutor_available()):
        return _error("请先开启局域网访问并启用白板伴学插件。", 409)
    lan_access.set_tutor(payload["enabled"])
    return _no_store(JsonResponse(_settings_payload(request)))


# Never relay /v1/check to a LAN peer. Its state, archive and personal memory
# belong to the desktop owner. Use only the plugin's server-side model settings.
_tutor_lock = threading.Lock()
_tutor_requests: deque[float] = deque()


def tutor_view(request):
    from . import companion_client, library_ai_settings, views
    from .models import PublishedQuestion

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if not getattr(request, "lan_device", None) or not lan_access.is_tutor_enabled() or not _tutor_available():
        return _error("请在电脑的局域网设置中允许使用伴学助手。", 403)
    rejected = views._guard(request)
    if rejected:
        return rejected
    data = views._body(request, limit=1_800_000) or {}
    message = data.get("message")
    if not isinstance(message, str) or not message.strip() or len(message) > 1600:
        return _error("请输入 1 到 1600 字的问题。", 400)
    snapshot = data.get("snapshot", "")
    if not isinstance(snapshot, str) or (
        snapshot and not re.fullmatch(r"data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+", snapshot)
    ):
        return _error("请重新选择白板截图。", 400)
    context = ""
    if data.get("publication_id"):
        try:
            uid = uuid.UUID(str(data["publication_id"]))
        except ValueError:
            return _error("请选择有效的题目。", 400)
        pub = PublishedQuestion.objects.filter(pk=uid, status=PublishedQuestion.Status.PUBLISHED).first()
        if not pub:
            return _error("这道题已不在题库中。", 404)
        context = str(pub.content.get("stem") or "")[:6000] + str(pub.content.get("options") or "")[:2400]
    if not _tutor_lock.acquire(blocking=False):
        return _error("老师正在回答，请稍后再试。", 429)
    try:
        now = time.monotonic()
        while _tutor_requests and _tutor_requests[0] < now - 60:
            _tutor_requests.popleft()
        if len(_tutor_requests) >= 8:
            return _error("提问较多，请稍后再试。", 429)
        _tutor_requests.append(now)
        _, brains = companion_client.resolve_brains_context(include_keys=True)
        cfg = brains.get("deep") or {}
        keys = cfg.get("api_keys") or []
        if not keys:
            return _error("请在电脑端检查伴学模型和密钥。", 503)
        if snapshot and not cfg.get("supports_images"):
            return _error("当前模型只支持文字，请取消附上笔迹，或在电脑上选择看图模型。", 400)
        prompt = (
            "你是随堂老师。帮助学生沿原思路核对，指出理由和下一步，明确要求时才给完整解法。"
            "只依据本次题干、选项、提问和附带的笔迹，缺少图示时先说明。公式用 $ 包裹。"
            f"\n题面：{context}\n学生：{message.strip()}"
        )
        body = library_ai_settings._build_chat_payload(cfg, prompt, [snapshot] if snapshot else [], 3000)
        response = requests.post(
            cfg["base_url"].rstrip("/") + "/chat/completions",
            headers={**cfg.get("extra_headers", {}), "Authorization": f"Bearer {keys[0]}"},
            json=body,
            timeout=(6, 90),
            allow_redirects=False,
        )
        if response.status_code == 200:
            answer, _ = library_ai_settings._response_content(response.json()["choices"][0]["message"])
            if answer and lan_access.is_tutor_enabled() and _tutor_available():
                return _no_store(JsonResponse({"answer": answer}))
    except Exception:  # Never send raw provider failures or credentials to a paired device.
        return _error("伴学暂时无法回复，请检查电脑端模型连接后重试。", 502)
    finally:
        _tutor_lock.release()
    return _error("没有收到可用回答，请检查电脑端模型和授权。", 502)


def manifest_view(request):
    """Public metadata only. No pairing codes, desktop paths or device IDs."""
    return JsonResponse(
        {
            "name": "题有据",
            "short_name": "题有据",
            "lang": "zh-CN",
            "start_url": "/eagle",
            "id": "/eagle",
            "scope": "/",
            "display": "standalone",
            "background_color": "#f6f8f6",
            "theme_color": "#096b52",
            "icons": [
                {"src": f"/lan/icon-{size}.png", "sizes": f"{size}x{size}", "type": "image/png"} for size in (192, 512)
            ],
        },
        content_type="application/manifest+json",
    )


@lru_cache(maxsize=2)
def _icon(size):
    with Image.open(settings.FRONTEND_ROOT / "app-icon-256.png") as image:
        buffer = io.BytesIO()
        image.convert("RGBA").resize((size, size), Image.Resampling.LANCZOS).save(buffer, "PNG")
        return buffer.getvalue()


def icon_view(request, size):
    return HttpResponse(_icon(size), content_type="image/png")


def photo_access_view(request):
    from .views import _body

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _mutation_guard(request)
    if rejected:
        return rejected
    data = _body(request, limit=1000) or {}
    if not isinstance(data.get("enabled"), bool):
        return _error("请指定是否允许拍照录题。", 400)
    if data["enabled"] and not lan_access.is_enabled():
        return _error("请先开启局域网访问。", 409)
    lan_access.set_photo(data["enabled"])
    return _no_store(JsonResponse(_settings_payload(request)))


_photo_lock = threading.Lock()
_photo_requests: deque[float] = deque()


def photo_view(request):
    """Receive one paired-device photo into the desktop manual intake queue."""
    from . import views
    from .models import Paper

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if not getattr(request, "lan_device", None) or not lan_access.is_photo_enabled():
        return _error("请在电脑上允许拍照录题。", 403)
    if request.headers.get("X-QB-Request") != "1" or request.content_type != "multipart/form-data":
        return _error("请使用拍照录题页面上传。", 400)
    length = request.META.get("CONTENT_LENGTH", "")
    if not length.isdigit() or not 0 < int(length) <= 10 * 1024 * 1024:
        return _error("照片过大，请重新拍摄或选择小于 10 MB 的图片。", 413)
    if not _photo_lock.acquire(blocking=False):
        return _error("电脑正在接收另一张照片，请稍后重试。", 429)
    try:
        now = time.monotonic()
        while _photo_requests and _photo_requests[0] < now - 60:
            _photo_requests.popleft()
        if len(_photo_requests) >= 15:
            return _error("上传较频繁，请稍后重试。", 429)
        _photo_requests.append(now)
        if request.POST or set(request.FILES) != {"photo"} or len(request.FILES.getlist("photo")) != 1:
            return _error("请一次上传一张照片。", 400)
        try:
            with Image.open(request.FILES["photo"], formats=["JPEG", "PNG", "WEBP"]) as source:
                if source.width * source.height > 20_000_000 or max(source.size) > 6500:
                    return _error("照片尺寸过大，请缩小后重试。", 413)
                image = ImageOps.exif_transpose(source).convert("RGB")
                image.thumbnail((3200, 3200), Image.Resampling.LANCZOS)
                image.info.clear()
                buf = io.BytesIO()
                image.save(buf, "JPEG", quality=94, subsampling=0)
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            return _error("无法读取这张照片，请重新拍摄或选择 JPEG、PNG 图片。", 400)
        if shutil.disk_usage(settings.DATA_ROOT).free < 512 * 1024 * 1024:
            return _error("电脑磁盘空间不足，照片未保存。", 507)
        if not lan_access.is_photo_enabled():
            return _error("电脑已关闭拍照录题。", 403)
        name = timezone.localtime().strftime("拍照录题-%Y%m%d-%H%M%S.jpg")
        upload = SimpleUploadedFile(name, buf.getvalue(), content_type="image/jpeg")
        result = views._upload_photos(request, [upload], parse_mode="manual")
        if result.status_code not in (200, 201):
            return _error("电脑未能保存照片，请重试。", 422)
        receipt = json.loads(result.content)
        paper = receipt["paper"]
        return _no_store(
            JsonResponse(
                {
                    "received": True,
                    "filename": paper["filename"],
                    "duplicate": bool(receipt.get("duplicate")),
                    "archived": bool(receipt.get("archived")),
                    "needs_attention": paper["status"] == Paper.Status.FAILED,
                },
                status=result.status_code,
            )
        )
    finally:
        _photo_lock.release()
