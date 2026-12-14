"""HTTP API views for the Knowledge Graph plugin (tiyouju-knowledge-graph)."""

from __future__ import annotations

import json
from typing import Any

from django.http import HttpRequest, HttpResponse, HttpResponseNotAllowed, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from . import knowledge_graph, plugins, views


def _json_body(request: HttpRequest) -> dict[str, Any]:
    raw = request.body or b""
    if not raw.strip():
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise knowledge_graph.KnowledgeGraphError("请求体不是有效的 JSON。") from exc
    if not isinstance(parsed, dict):
        raise knowledge_graph.KnowledgeGraphError("请求体必须是 JSON 对象。")
    return parsed


def _require_enabled() -> HttpResponse | None:
    if not plugins.is_plugin_enabled(plugins.PLUGIN_KNOWLEDGE_GRAPH):
        return JsonResponse(
            {
                "ok": False,
                "plugin_disabled": True,
                "error": "「知识图谱」扩展尚未开启，请先在「设置 → 扩展」免费开启。",
            },
            status=403,
        )
    return None


def _bool_param(request: HttpRequest, name: str, default: bool) -> bool:
    raw = request.GET.get(name)
    if raw is None or raw == "":
        return default
    return str(raw).strip().lower() not in {"0", "false", "no", "off"}


def _int_param(request: HttpRequest, name: str, default: int | None = None) -> int | None:
    raw = request.GET.get(name)
    if raw is None or raw == "":
        return default
    try:
        return int(str(raw).strip())
    except ValueError:
        return default


@csrf_exempt
def packs_view(request: HttpRequest) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method == "GET":
        try:
            return JsonResponse(knowledge_graph.list_packs())
        except knowledge_graph.KnowledgeGraphError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    if request.method == "POST":
        rejected = views._guard(request, json_body=True)
        if rejected:
            return rejected
        try:
            body = _json_body(request)
            result = knowledge_graph.create_custom_pack(
                name=str(body.get("name") or ""),
                description=str(body.get("description") or ""),
                subject=str(body.get("subject") or "custom"),
            )
            return JsonResponse(result, status=201)
        except knowledge_graph.KnowledgeGraphError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    return HttpResponseNotAllowed(["GET", "POST"])


@csrf_exempt
def pack_delete_view(request: HttpRequest, pack_id: str) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "DELETE":
        return HttpResponseNotAllowed(["DELETE"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    try:
        return JsonResponse(knowledge_graph.delete_pack(pack_id))
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def pack_import_view(request: HttpRequest) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    primary = request.FILES.get("file") or request.FILES.get("archive") or request.FILES.get("topics")
    if primary is None:
        return JsonResponse(
            {"ok": False, "error": "请选择 .zip 数据包（如 cn-math-taxonomy-data-*.zip）或 topics.json 文件。"},
            status=400,
        )
    if primary.size and primary.size > knowledge_graph.MAX_IMPORT_BYTES:
        return JsonResponse({"ok": False, "error": "文件体积超过安全上限（64 MB）。"}, status=413)
    deps_file = request.FILES.get("dependencies")
    deps_bytes = deps_file.read() if deps_file is not None else None
    try:
        result = knowledge_graph.import_pack_from_bytes(
            primary_bytes=primary.read(),
            primary_filename=str(primary.name or "imported.json"),
            deps_bytes=deps_bytes,
            name=str(request.POST.get("name") or ""),
        )
        return JsonResponse(result)
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def pack_fetch_cn_math_view(request: HttpRequest) -> HttpResponse:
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
        ack = bool(body.get("acknowledge_non_commercial", False))
        result = knowledge_graph.fetch_cn_math_taxonomy_pack(acknowledge_non_commercial=ack)
        return JsonResponse(result)
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


def pack_index_view(request: HttpRequest, pack_id: str) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        subject = str(request.GET.get("subject") or "")
        return JsonResponse(knowledge_graph._pack_index_payload(pack_id, subject=subject))
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


def pack_graph_view(request: HttpRequest, pack_id: str) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        mode = str(request.GET.get("mode") or "focus").strip().lower()
        if mode not in {"focus", "overview"}:
            mode = "focus"
        up_depth = _int_param(request, "up_depth", 2)
        down_depth = _int_param(request, "down_depth", 1)
        grade_val = _int_param(request, "grade", None)
        result = knowledge_graph.query_subgraph(
            pack_id,
            subject=str(request.GET.get("subject") or ""),
            mode=mode,
            focus_id=str(request.GET.get("focus_id") or ""),
            up_depth=2 if up_depth is None else up_depth,
            down_depth=1 if down_depth is None else down_depth,
            include_soft=_bool_param(request, "include_soft", True),
            include_cooccurrence=_bool_param(request, "include_cooccurrence", True),
            only_with_questions=_bool_param(request, "only_with_questions", False),
            grade=grade_val,
            domain=str(request.GET.get("domain") or ""),
        )
        return JsonResponse(result)
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


def pack_export_view(request: HttpRequest, pack_id: str) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        filename, payload = knowledge_graph.export_pack_json(pack_id)
        resp = HttpResponse(payload, content_type="application/json; charset=utf-8")
        resp["Content-Disposition"] = f'attachment; filename="{filename}"'
        return resp
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def pack_nodes_view(request: HttpRequest, pack_id: str) -> HttpResponse:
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
        raw_criteria = body.get("mastery_criteria")
        criteria = [str(x).strip() for x in raw_criteria if str(x).strip()] if isinstance(raw_criteria, list) else []
        result = knowledge_graph.add_custom_node(
            pack_id,
            name=str(body.get("name") or ""),
            subject=str(body.get("subject") or ""),
            domain=str(body.get("domain") or ""),
            chapter=str(body.get("chapter") or ""),
            description=str(body.get("description") or ""),
            mastery_criteria=criteria,
        )
        return JsonResponse(result, status=201)
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


def node_detail_view(request: HttpRequest, pack_id: str, topic_id: str) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        return JsonResponse(knowledge_graph.get_node_detail(pack_id, topic_id))
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def node_mapping_view(request: HttpRequest, pack_id: str, topic_id: str) -> HttpResponse:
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
        result = knowledge_graph.update_node_tag_mapping(
            pack_id,
            topic_id,
            tag_id=str(body.get("tag_id") or ""),
            action=str(body.get("action") or "bind").strip().lower(),
        )
        return JsonResponse(result)
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def pack_edges_view(request: HttpRequest, pack_id: str) -> HttpResponse:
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
        result = knowledge_graph.add_custom_edge(
            pack_id,
            prerequisite_id=str(body.get("prerequisite_id") or body.get("prerequisiteId") or ""),
            topic_id=str(body.get("topic_id") or body.get("topicId") or ""),
            strength=str(body.get("strength") or "hard"),
            reason=str(body.get("reason") or ""),
        )
        return JsonResponse(result, status=201)
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def pack_edge_delete_view(request: HttpRequest, pack_id: str, edge_id: str) -> HttpResponse:
    disabled = _require_enabled()
    if disabled:
        return disabled
    if request.method != "DELETE":
        return HttpResponseNotAllowed(["DELETE"])
    rejected = views._guard(request, json_body=False)
    if rejected:
        return rejected
    try:
        return JsonResponse(knowledge_graph.delete_custom_edge(pack_id, edge_id))
    except knowledge_graph.KnowledgeGraphError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
