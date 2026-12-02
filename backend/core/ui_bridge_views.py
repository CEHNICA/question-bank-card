"""Local-only HTTP endpoints for the read-only UI bridge (qb-ui/1)."""

from __future__ import annotations

import json

from django.http import HttpRequest, HttpResponseNotAllowed, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from . import ui_bridge

_LOCAL_ADDRESSES = {"127.0.0.1", "::1"}


def _error(message: str, status: int = 400, code: str = "bad_request") -> JsonResponse:
    response = JsonResponse({"error": message, "code": code}, status=status)
    response["Cache-Control"] = "no-store"
    return response


def _guard(request: HttpRequest, *, json_body: bool = True) -> JsonResponse | None:
    if request.META.get("REMOTE_ADDR", "") not in _LOCAL_ADDRESSES:
        return _error("界面桥只能在本机使用。", 403, "local_only")
    if request.headers.get("X-QB-Request") != "1":
        return _error("请求需从题库页面发起。", 403, "bad_origin")
    if json_body and request.content_type != "application/json":
        return _error("请求格式不正确。", 415, "bad_content_type")
    return None


def _body(request: HttpRequest, limit: int = 64_000) -> dict | None:
    if len(request.body) > limit:
        return None
    try:
        payload = json.loads(request.body or b"{}")
    except (ValueError, TypeError):
        return None
    return payload if isinstance(payload, dict) else None


def _json(payload: dict, status: int = 200) -> JsonResponse:
    response = JsonResponse(payload, status=status)
    response["Cache-Control"] = "no-store"
    return response


def _run(action, *args, **kwargs) -> JsonResponse:
    try:
        return _json(action(*args, **kwargs))
    except ui_bridge.UiBridgeError as error:
        return _error(error.message, error.status, error.code)
    except (TypeError, ValueError) as error:
        return _error(f"界面桥参数不正确：{error}", 400, "bad_request")


# ---------------------------------------------------------------- 页面侧


@csrf_exempt
def page_register(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused is not None:
        return refused
    payload = _body(request, 32_000)
    if payload is None:
        return _error("注册信息必须是 JSON 对象。", 400, "bad_request")
    return _run(ui_bridge.register_page, payload)


@csrf_exempt
def page_state(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused is not None:
        return refused
    payload = _body(request, 600_000)
    if payload is None:
        return _error("界面快照必须是 JSON 对象，且不超过 600 KB。", 413, "snapshot_too_large")
    return _run(ui_bridge.page_state, payload)


@csrf_exempt
def page_result(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused is not None:
        return refused
    payload = _body(request, 600_000)
    if payload is None:
        return _error("命令结果必须是 JSON 对象。", 400, "bad_result")
    return _run(ui_bridge.page_result, payload)


@csrf_exempt
def page_leave(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused is not None:
        return refused
    payload = _body(request, 8_000)
    if payload is None:
        return _error("请求格式不正确。", 400, "bad_request")
    return _run(ui_bridge.page_leave, payload)


def page_poll(request: HttpRequest):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    refused = _guard(request, json_body=False)
    if refused is not None:
        return refused
    tab_id = str(request.GET.get("tab_id") or "").strip()
    try:
        wait = float(request.GET.get("wait", "20"))
    except (TypeError, ValueError):
        wait = 20.0
    return _run(ui_bridge.page_poll, tab_id, wait)


# ---------------------------------------------------------------- 助手侧


def agent_state(request: HttpRequest):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    refused = _guard(request, json_body=False)
    if refused is not None:
        return refused
    detail = str(request.GET.get("detail") or "summary").strip().lower()
    if detail not in {"summary", "full"}:
        return _error("detail 只能是 summary 或 full。", 400, "bad_request")
    try:
        wait = float(request.GET.get("wait", "0"))
    except (TypeError, ValueError):
        wait = 0.0
    include_snapshot = str(request.GET.get("include_snapshot") or "").lower() in {"1", "true", "yes"}
    return _run(
        ui_bridge.agent_state,
        tab_id=str(request.GET.get("tab") or "").strip() or None,
        detail=detail,
        focus=str(request.GET.get("focus") or "").strip(),
        wait_seconds=max(0.0, min(wait, 3.0)),
        include_snapshot=include_snapshot,
    )


@csrf_exempt
def agent_wait(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused is not None:
        return refused
    payload = _body(request, 8_000)
    if payload is None:
        return _error("等待请求必须是 JSON 对象。", 400, "bad_request")
    try:
        since = int(payload.get("since") or 0)
        timeout = float(payload.get("timeout") or 20.0)
    except (TypeError, ValueError):
        return _error("since/timeout 格式不正确。", 400, "bad_request")
    return _run(
        ui_bridge.agent_wait,
        tab_id=str(payload.get("tab") or "").strip() or None,
        since=max(0, since),
        timeout=timeout,
        include_snapshot=bool(payload.get("include_snapshot")),
    )


def agent_history(request: HttpRequest):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    refused = _guard(request, json_body=False)
    if refused is not None:
        return refused
    try:
        limit = int(request.GET.get("limit", "30"))
    except (TypeError, ValueError):
        limit = 30
    return _run(
        ui_bridge.agent_history, tab_id=str(request.GET.get("tab") or "").strip() or None, limit=max(1, min(limit, 100))
    )


def agent_status(request: HttpRequest):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    refused = _guard(request, json_body=False)
    if refused is not None:
        return refused
    return _run(ui_bridge.tabs_status)
