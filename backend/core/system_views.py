"""Static assets and system pages views."""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import time
from pathlib import Path

from django.conf import settings
from django.http import (
    FileResponse,
    Http404,
    HttpResponse,
    HttpResponseNotAllowed,
    HttpResponseNotModified,
    JsonResponse,
)
from django.views.decorators.csrf import csrf_exempt

FRONTEND = settings.FRONTEND_ROOT
_ASSET_SUFFIXES = {".js", ".css", ".png", ".woff2", ".woff", ".ttf"}
_ASSET_VERSION_TTL = 60.0
_asset_version_cache: dict[str, tuple[float, str]] = {}
_page_html_cache: dict[str, tuple[tuple[int, int, str], str]] = {}
_ASSET_URL_RE = re.compile(r'((?:src|href)=")(/[A-Za-z0-9._/-]+\.(?:js|css))(\?v=[^"]*)?(")')


def _etag_matches(request, etag: str) -> bool:
    if not etag or request is None:
        return False
    inm = request.headers.get("If-None-Match", "")
    if not inm:
        return False
    if inm.strip() == "*":
        return True
    target = etag.removeprefix("W/").strip()
    return any(token.strip().removeprefix("W/").strip() == target for token in inm.split(","))


def _file(path: Path, content_type: str, request=None, *, cache_control: str | None = None):
    try:
        stat = path.stat()
    except OSError:
        raise Http404 from None
    if not path.is_file():
        raise Http404
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    if _etag_matches(request, etag):
        response = HttpResponseNotModified()
        response["ETag"] = etag
        if cache_control:
            response["Cache-Control"] = cache_control
        return response
    response = FileResponse(path.open("rb"), content_type=content_type)
    response["ETag"] = etag
    if cache_control:
        response["Cache-Control"] = cache_control
    return response


def _asset_version() -> str:
    now = time.monotonic()
    cached = _asset_version_cache.get("value")
    if cached is not None and now - cached[0] < _ASSET_VERSION_TTL:
        return cached[1]
    digest = hashlib.sha1()
    try:
        for path in sorted(FRONTEND.rglob("*")):
            if path.suffix.lower() not in _ASSET_SUFFIXES or not path.is_file():
                continue
            stat = path.stat()
            relative = path.relative_to(FRONTEND).as_posix()
            digest.update(f"{relative}:{stat.st_mtime_ns}:{stat.st_size};".encode())
    except OSError:
        pass
    value = digest.hexdigest()[:12]
    _asset_version_cache["value"] = (now, value)
    return value


def _etag_for(path: Path) -> str:
    try:
        stat = path.stat()
    except OSError:
        return ""
    return f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'


def _page(name: str):
    original_name = name

    def view(request):
        if request.method != "GET":
            return HttpResponseNotAllowed(["GET"])
        version = _asset_version()
        name = original_name
        lan_page = name in {"whiteboard/index.html", "eagle/index.html"} and getattr(request, "lan_device", None)
        if lan_page:
            name = "lan/index.html"
        page_path = FRONTEND / name
        try:
            stat = page_path.stat()
        except OSError:
            raise Http404 from None
        cache_key = (stat.st_mtime_ns, stat.st_size, version)
        cached = _page_html_cache.get(name)
        if cached is not None and cached[0] == cache_key:
            text = cached[1]
        else:
            try:
                raw = page_path.read_text(encoding="utf-8")
            except OSError:
                raise Http404 from None
            text = _ASSET_URL_RE.sub(lambda match: f"{match.group(1)}{match.group(2)}?v={version}{match.group(4)}", raw)
            _page_html_cache[name] = (cache_key, text)
        # 在共享模板缓存之外标记局域网设备与白板写入权限，不影响下一次本机访问。
        if lan_page:
            from . import lan_access

            write_flag = "1" if lan_access.is_whiteboard_write_enabled() else "0"
            text = text.replace("<html ", f'<html data-qb-lan="1" data-qb-lan-write="{write_flag}" ', 1)
        response = HttpResponse(text, content_type="text/html; charset=utf-8")
        response["Cache-Control"] = "no-cache"
        return response

    return view


def _frontend(name: str, content_type: str):
    def view(request):
        if request.method != "GET":
            return HttpResponseNotAllowed(["GET"])
        if "html" in content_type:
            response = _file(FRONTEND / name, content_type)
            response["Cache-Control"] = "no-cache, no-store, must-revalidate"
            response["Pragma"] = "no-cache"
            response["Expires"] = "0"
            return response
        # 带 ?v=<fingerprint> 的静态资源可直接交给浏览器长效强缓存（0 毫秒内存命中）
        cache_control = "public, max-age=31536000, immutable" if request.GET.get("v") else "public, max-age=604800"
        return _file(FRONTEND / name, content_type, request, cache_control=cache_control)

    return view


index_page = _page("index.html")
library_page = _page("library.html")
app_script = _frontend("app.js", "application/javascript; charset=utf-8")
render_script = _frontend("qb-render.js", "application/javascript; charset=utf-8")
library_script = _frontend("library.js", "application/javascript; charset=utf-8")
library_tag_manager_script = _frontend("library-tag-manager.js", "application/javascript; charset=utf-8")
library_tag_manager_styles = _frontend("library-tag-manager.css", "text/css; charset=utf-8")
library_tag_map_script = _frontend("library-tag-map.js", "application/javascript; charset=utf-8")
library_tag_map_styles = _frontend("library-tag-map.css", "text/css; charset=utf-8")
library_diff_script = _frontend("library-diff.js", "application/javascript; charset=utf-8")
library_workspace_script = _frontend("library-workspace.js", "application/javascript; charset=utf-8")
library_toc_script = _frontend("library-toc.js", "application/javascript; charset=utf-8")
library_solutions_script = _frontend("library-solutions.js", "application/javascript; charset=utf-8")
library_question_editor_script = _frontend("library-question-editor.js", "application/javascript; charset=utf-8")
library_answer_editor_script = _frontend("library-answer-editor.js", "application/javascript; charset=utf-8")
library_ai_script = _frontend("library-ai-settings.js", "application/javascript; charset=utf-8")
export_settings_script = _frontend("export-settings.js", "application/javascript; charset=utf-8")
lan_access_script = _frontend("lan-access-settings.js", "application/javascript; charset=utf-8")
pair_page = _page("pair.html")
library_transfer_script = _frontend("library-transfer.js", "application/javascript; charset=utf-8")
library_question_viewer_script = _frontend("library-question-viewer.js", "application/javascript; charset=utf-8")
browser_interactions_script = _frontend("browser-interactions.js", "application/javascript; charset=utf-8")
ui_bridge_script = _frontend("ui-bridge.js", "application/javascript; charset=utf-8")
site_drawer_script = _frontend("site-drawer.js", "application/javascript; charset=utf-8")
exam_export_script = _frontend("exam-export.js", "application/javascript; charset=utf-8")
exam_layout_script = _frontend("exam-layout.js", "application/javascript; charset=utf-8")
styles = _frontend("styles.css", "text/css; charset=utf-8")
api_redesign_styles = _frontend("api-redesign.css", "text/css; charset=utf-8")
library_styles = _frontend("library.css", "text/css; charset=utf-8")
library_reading_styles = _frontend("library-reading.css", "text/css; charset=utf-8")
favicon = _frontend("favicon.png", "image/png")
app_icon_256 = _frontend("app-icon-256.png", "image/png")


def favicon_ico(request):
    """返回多尺寸 Windows 图标，避免 Edge/Chrome 应用窗口导航或冷启动时回退默认图标。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    ico_path = FRONTEND.parent / "assets" / "app.ico"
    if not ico_path.is_file():
        ico_path = Path(settings.BASE_DIR).parent / "assets" / "app.ico"
    return _file(ico_path, "image/x-icon", request, cache_control="public, max-age=604800")


startup_hint_script = _frontend("startup-hint.js", "application/javascript; charset=utf-8")
startup_hint_styles = _frontend("startup-hint.css", "text/css; charset=utf-8")


def katex_asset(request, asset: str):
    if asset in {"katex.min.js", "contrib/auto-render.min.js"}:
        content_type = "application/javascript; charset=utf-8"
    elif asset == "katex.min.css":
        content_type = "text/css; charset=utf-8"
    elif re.fullmatch(r"fonts/KaTeX_[A-Za-z0-9_-]+\.(?:woff2?|ttf)", asset):
        content_type = {"woff2": "font/woff2", "woff": "font/woff", "ttf": "font/ttf"}[asset.rsplit(".", 1)[1]]
    else:
        raise Http404
    return _file(
        FRONTEND / "vendor" / "katex" / asset,
        content_type,
        request,
        cache_control="public, max-age=31536000, immutable",
    )


def js_draw_asset(request, asset: str):
    if asset == "js-draw.bundle.js":
        content_type = "application/javascript; charset=utf-8"
    elif asset == "Editor.css":
        content_type = "text/css; charset=utf-8"
    else:
        raise Http404
    return _file(
        FRONTEND / "vendor" / "js-draw" / asset,
        content_type,
        request,
        cache_control="public, max-age=31536000, immutable",
    )


def whiteboard_avatar_asset(request, asset: str):
    if re.fullmatch(r"(?:lively|gentle|mentor|minimal)\.(?:webp|png)", asset):
        content_type = "image/webp" if asset.endswith(".webp") else "image/png"
    else:
        raise Http404
    return _file(
        FRONTEND / "whiteboard" / "avatars" / asset,
        content_type,
        request,
        cache_control="public, max-age=31536000, immutable",
    )


def health(request):
    return JsonResponse({"ok": True, "app": "question-bank-card"})


@csrf_exempt
def internal_checkpoint(request):
    """供桌面启动器在关闭服务前调用的本机鉴权 WAL Checkpoint 接口。

    仅接受本机回环请求且请求头 ``X-Tiyouju-Shutdown-Token`` 必须与启动器注入的
    ``QB_SHUTDOWN_TOKEN`` 恒等（使用常量时间比较），防止外部或浏览器脚本误触。
    """
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    remote = str(request.META.get("REMOTE_ADDR") or "").strip()
    if remote not in {"127.0.0.1", "::1", "localhost"}:
        return JsonResponse({"ok": False, "error": "forbidden"}, status=403)
    expected = str(os.environ.get("QB_SHUTDOWN_TOKEN") or "").strip()
    provided = str(request.headers.get("X-Tiyouju-Shutdown-Token") or "").strip()
    if not expected or not provided or not hmac.compare_digest(expected, provided):
        return JsonResponse({"ok": False, "error": "unauthorized"}, status=403)

    from django.db import connection

    from . import sqlite_safety

    sqlite_safety.ensure_connection_matches_disk(connection)
    result = sqlite_safety.checkpoint_django_connection(connection, mode="TRUNCATE")
    # 停机前主动释放连接，协助 SQLite 正常卸载 WAL/SHM 映射
    try:
        connection.close()
    except Exception:  # noqa: BLE001
        pass
    status_code = 200 if result.get("ok") else 500
    return JsonResponse(result, status=status_code)
