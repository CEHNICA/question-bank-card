"""HTTP API views for the Document Reader plugin (资料阅读器 / tiyouju-reader)."""

from __future__ import annotations

import json
import urllib.parse
import uuid
from typing import Any

from django.http import HttpRequest, HttpResponse, HttpResponseNotAllowed, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from . import plugins, reader, views


def _require_enabled() -> HttpResponse | None:
    if not plugins.is_plugin_enabled(plugins.PLUGIN_READER):
        return JsonResponse(
            {
                "ok": False,
                "plugin_disabled": True,
                "error": "「资料阅读器」插件尚未开启，请先在「设置 → 扩展」免费开启。",
            },
            status=403,
        )
    return None


def _json_body(request: HttpRequest) -> dict[str, Any]:
    raw = request.body or b""
    if not raw.strip():
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise reader.ReaderError("请求体不是有效的 JSON。") from exc
    if not isinstance(parsed, dict):
        raise reader.ReaderError("请求体必须是 JSON 对象。")
    return parsed


@csrf_exempt
def documents_view(request: HttpRequest) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        query = str(request.GET.get("q") or "").strip()
        material_type = str(request.GET.get("material_type") or "").strip()
        include_archived = str(request.GET.get("include_archived") or "").strip().lower() in {"1", "true", "yes"}
        return JsonResponse(
            reader.list_documents(query=query, material_type=material_type, include_archived=include_archived)
        )
    except reader.ReaderError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def document_detail_view(request: HttpRequest, paper_id: uuid.UUID) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        return JsonResponse(reader.get_document(paper_id))
    except reader.ReaderError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def document_meta_view(request: HttpRequest, paper_id: uuid.UUID) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method not in {"PUT", "POST"}:
        return HttpResponseNotAllowed(["PUT", "POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request)
        return JsonResponse(reader.save_document_meta(paper_id, body))
    except reader.ReaderError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def page_annotations_view(request: HttpRequest, paper_id: uuid.UUID, page_idx: int) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method == "GET":
        try:
            return JsonResponse(reader.get_page_annotations(paper_id, page_idx))
        except reader.ReaderError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    if request.method in {"PUT", "POST"}:
        rejected = views._guard(request, json_body=True)
        if rejected:
            return rejected
        try:
            body = _json_body(request)
            return JsonResponse(reader.save_page_annotations(paper_id, page_idx, body))
        except reader.ReaderError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    return HttpResponseNotAllowed(["GET", "PUT", "POST"])


@csrf_exempt
def question_linkage_view(request: HttpRequest, question_id: int) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        return JsonResponse(reader.get_question_linkage(question_id))
    except reader.ReaderError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def append_question_note_view(request: HttpRequest, publication_id: uuid.UUID) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request)
        return JsonResponse(reader.append_question_note(publication_id, str(body.get("text") or "")))
    except reader.ReaderError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def save_solution_figure_view(request: HttpRequest, publication_id: uuid.UUID) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request)
        return JsonResponse(
            reader.save_annotation_as_solution_figure(publication_id, str(body.get("snapshot_data_url") or ""))
        )
    except reader.ReaderError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def snip_question_view(request: HttpRequest, paper_id: uuid.UUID) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request)
        return JsonResponse(reader.snip_question(paper_id, body), status=201)
    except reader.ReaderError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def export_pdf_view(request: HttpRequest, paper_id: uuid.UUID) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=True)
    if rejected:
        return rejected
    try:
        body = _json_body(request)
        pdf_bytes, filename = reader.export_annotated_pdf(paper_id, body)
        encoded = urllib.parse.quote(filename)
        resp = HttpResponse(pdf_bytes, content_type="application/pdf")
        resp["Content-Disposition"] = f"attachment; filename=\"reader-export.pdf\"; filename*=UTF-8''{encoded}"
        resp["Cache-Control"] = "no-store"
        return resp
    except reader.ReaderError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
