"""HTTP views for the TiYouJu (TUG) Plugin Manager and controlled Host LLM proxy."""

from __future__ import annotations

import hmac
import json
from typing import Any

from django.http import HttpRequest, HttpResponse, HttpResponseNotAllowed, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from . import companion_client, library_ai_settings, plugins, provider_catalog, views


def _json_body(request: HttpRequest) -> dict[str, Any]:
    raw = request.body or b""
    if not raw.strip():
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise plugins.PluginError("请求体不是有效的 JSON。") from exc
    if not isinstance(parsed, dict):
        raise plugins.PluginError("请求体必须是 JSON 对象。")
    return parsed


def _host_token_authorized(request: HttpRequest) -> bool:
    expected = plugins.get_host_llm_token()
    provided = str(request.headers.get("X-Plugin-Host-Token") or "").strip()
    return bool(expected and provided and hmac.compare_digest(provided, expected))


def plugins_list_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    return JsonResponse(plugins.list_plugins_payload())


def plugins_active_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    return JsonResponse(plugins.active_plugins_payload())


@csrf_exempt
def plugin_toggle_view(request: HttpRequest, plugin_id: str) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request)
        if "enabled" not in body or not isinstance(body["enabled"], bool):
            raise plugins.PluginError("请提供布尔字段 enabled。")
        result = plugins.set_plugin_enabled(plugin_id, body["enabled"])
        return JsonResponse(result)
    except plugins.PluginError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def plugin_install_view(request: HttpRequest, plugin_id: str) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    try:
        result = plugins.install_plugin(plugin_id)
        return JsonResponse(result)
    except plugins.PluginError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def plugin_install_archive_view(request: HttpRequest, plugin_id: str) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    upload = request.FILES.get("archive") or request.FILES.get("file")
    if upload is None:
        return JsonResponse({"ok": False, "error": "请选择 .tugplugin 或 .zip 插件安装包。"}, status=400)
    if upload.size and upload.size > plugins.MAX_PLUGIN_ARCHIVE_BYTES:
        return JsonResponse({"ok": False, "error": "插件包体积超过安全上限（220 MB）。"}, status=413)
    try:
        raw = upload.read()
        result = plugins.install_plugin_archive(plugin_id, raw)
        return JsonResponse(result)
    except plugins.PluginError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def plugin_uninstall_view(request: HttpRequest, plugin_id: str) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    try:
        result = plugins.uninstall_plugin(plugin_id)
        return JsonResponse(result)
    except plugins.PluginError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


def plugin_check_update_view(request: HttpRequest, plugin_id: str) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        result = plugins.check_plugin_update(plugin_id)
        return JsonResponse(result)
    except plugins.PluginError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def plugin_update_view(request: HttpRequest, plugin_id: str) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    try:
        result = plugins.update_plugin(plugin_id)
        return JsonResponse(result)
    except plugins.PluginError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def plugin_dismiss_prompt_view(request: HttpRequest, plugin_id: str) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    try:
        return JsonResponse(plugins.dismiss_prompt(plugin_id))
    except plugins.PluginError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def companion_override_key_view(request: HttpRequest) -> HttpResponse:
    if request.method == "GET":
        return JsonResponse({"ok": True, "override_key": plugins.load_companion_override_key(include_secret=False)})
    if request.method in {"PUT", "POST"}:
        rejected = views._guard(request, json_body=True)
        if rejected:
            return rejected
        try:
            body = _json_body(request)
            saved = plugins.save_companion_override_key(
                provider=str(body.get("provider") or ""),
                api_key=str(body.get("api_key") or ""),
                model=str(body.get("model") or ""),
                base_url=str(body.get("base_url") or ""),
            )
            return JsonResponse({"ok": True, "override_key": saved})
        except plugins.PluginError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    if request.method == "DELETE":
        rejected = views._guard(request, json_body=False)
        if rejected:
            return rejected
        return JsonResponse({"ok": True, "override_key": plugins.clear_companion_override_key()})
    return HttpResponseNotAllowed(["GET", "PUT", "POST", "DELETE"])


def host_llm_models_view(request: HttpRequest) -> HttpResponse:
    """Controlled host capability: expose configured model catalog without ever revealing API keys."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    return JsonResponse({"ok": True, "engines": companion_client.build_engines_catalog()})


@csrf_exempt
def host_llm_invoke_view(request: HttpRequest) -> HttpResponse:
    """Controlled host LLM proxy so local plugins invoke configured models without touching raw keys."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if not _host_token_authorized(request):
        rejected = views._guard(request, json_body=True)
        if rejected:
            return rejected
    try:
        body = _json_body(request)
        provider = str(body.get("provider") or "").strip()
        model = str(body.get("model") or "").strip()
        prompt = str(body.get("prompt") or "")
        raw_images = body.get("image_urls")
        image_urls: list[Any] = raw_images if isinstance(raw_images, list) else []
        max_tokens = int(body.get("max_tokens") or 1200)
        if not provider or provider not in provider_catalog.ANSWER_DEFAULTS:
            raise plugins.PluginError("请指定有效的服务商 provider。")
        if not prompt.strip():
            raise plugins.PluginError("prompt 不能为空。")
        defaults = provider_catalog.ANSWER_DEFAULTS[provider]
        req_cfg: dict[str, Any] = {
            "provider": provider,
            "model": model or str(defaults["model"]),
            "base_url": str(defaults["base_url"]).rstrip("/"),
            "supports_images": bool(defaults.get("supports_images", True)),
            "thinking": bool(body.get("thinking", False)),
        }
        key_states = library_ai_settings.saved_key_status()
        if not key_states.get(provider, {}).get("configured"):
            raise plugins.PluginError(
                f"底座尚未配置 {provider_catalog.PROVIDER_NAMES.get(provider, provider)} 密钥。", status=400
            )
        clean_images = [str(u) for u in image_urls if isinstance(u, str) and u.strip()][:8]
        with library_ai_settings._provider_gate(req_cfg):
            text, usage = library_ai_settings._request(
                req_cfg, prompt, image_urls=clean_images, max_tokens=max(64, min(max_tokens, 8192))
            )
        return JsonResponse({"ok": True, "text": text, "usage": usage})
    except plugins.PluginError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except library_ai_settings.ServiceError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=502)
