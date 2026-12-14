"""Django HTTP views for the local TiYouJu feedback inbox."""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import quote

from django.http import FileResponse, HttpRequest, HttpResponse, HttpResponseNotAllowed, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from . import export_preferences, feedback, views


def _json_body(request: HttpRequest, *, limit: int = 20 * 1024 * 1024) -> dict[str, Any]:
    raw = request.body or b""
    if len(raw) > limit:
        raise feedback.FeedbackError("请求体体积超出限制。", status=413)
    if not raw.strip():
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise feedback.FeedbackError("请求体不是有效的 JSON。") from exc
    if not isinstance(parsed, dict):
        raise feedback.FeedbackError("请求体必须是 JSON 对象。")
    return parsed


def feedback_state_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    resp = JsonResponse(feedback.get_state())
    resp["Cache-Control"] = "no-store"
    return resp


@csrf_exempt
def feedback_settings_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request, limit=16_384)
        return JsonResponse(feedback.update_settings(body))
    except feedback.FeedbackError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def feedback_draft_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request, limit=64_000)
        return JsonResponse(feedback.save_draft(body))
    except feedback.FeedbackError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def feedback_dismiss_reminder_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    return JsonResponse(feedback.dismiss_reminder())


@csrf_exempt
def feedback_items_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    content_type = str(request.content_type or "").lower()
    is_json = content_type == "application/json"
    rejected = views._guard(request, json_body=is_json)
    if rejected:
        return rejected
    try:
        if is_json:
            body = _json_body(request)
            result = feedback.add_item(
                data_url=str(body.get("image_data_url") or body.get("data_url") or ""),
                page_path=str(body.get("page_path") or ""),
                page_title=str(body.get("page_title") or ""),
                scene=str(body.get("scene") or ""),
                caption=str(body.get("caption") or ""),
            )
            return JsonResponse(result, status=201)
        upload = request.FILES.get("file") or request.FILES.get("image")
        if upload is None:
            raise feedback.FeedbackError("请选择或粘贴一张图片。")
        if upload.size and upload.size > feedback.MAX_INPUT_IMAGE_BYTES:
            raise feedback.FeedbackError("单张截图不能超过 12 MB。", status=413)
        result = feedback.add_item(
            raw_bytes=upload.read(),
            page_path=str(request.POST.get("page_path") or ""),
            page_title=str(request.POST.get("page_title") or ""),
            scene=str(request.POST.get("scene") or ""),
            caption=str(request.POST.get("caption") or ""),
        )
        return JsonResponse(result, status=201)
    except feedback.FeedbackError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def feedback_item_detail_view(request: HttpRequest, item_id: str) -> HttpResponse:
    if request.method not in ("PATCH", "POST", "DELETE"):
        return HttpResponseNotAllowed(["PATCH", "POST", "DELETE"])
    is_delete = request.method == "DELETE"
    rejected = views._guard(request, json_body=not is_delete)
    if rejected:
        return rejected
    try:
        if is_delete:
            return JsonResponse(feedback.delete_item(item_id))
        body = _json_body(request)
        return JsonResponse(feedback.update_item(item_id, body))
    except feedback.FeedbackError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def feedback_clear_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    clear_draft = False
    if request.content_type == "application/json" and request.body:
        try:
            body = _json_body(request, limit=4096)
            clear_draft = bool(body.get("clear_draft"))
        except feedback.FeedbackError:
            clear_draft = False
    return JsonResponse(feedback.clear_inbox(clear_draft=clear_draft))


def feedback_image_view(request: HttpRequest, item_id: str) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    original = request.GET.get("original") == "1"
    try:
        path = feedback.resolve_item_image_path(item_id, original=original)
    except feedback.FeedbackError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    resp = FileResponse(path.open("rb"), content_type="image/png")
    resp["Cache-Control"] = "no-store"
    return resp


@csrf_exempt
def feedback_send_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request, limit=128_000)
        item_ids = body.get("item_ids")
        if item_ids is not None and not isinstance(item_ids, list):
            raise feedback.FeedbackError("item_ids 必须是列表。")
        result = feedback.send_to_author(
            category=body.get("category"), message=body.get("message"), contact=body.get("contact"), item_ids=item_ids
        )
        return JsonResponse(result)
    except feedback.FeedbackError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def feedback_export_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request, limit=128_000)
        item_ids = body.get("item_ids")
        if item_ids is not None and not isinstance(item_ids, list):
            raise feedback.FeedbackError("item_ids 必须是列表。")
        bundle_bytes, filename, img_count = feedback.export_bundle(
            category=body.get("category"), message=body.get("message"), contact=body.get("contact"), item_ids=item_ids
        )
    except feedback.FeedbackError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)

    response = HttpResponse(bundle_bytes, content_type="application/zip")
    encoded_name = quote(filename)
    response["Content-Disposition"] = f"attachment; filename=\"tiyouju-feedback.zip\"; filename*=UTF-8''{encoded_name}"
    response["Cache-Control"] = "no-store"
    return export_preferences.deliver(request, response, bundle_bytes, filename, count=img_count)
