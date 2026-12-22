"""Start whole-image AI reading for a manual single-photo task.

LAN camera uploads deliberately create a manual cut task only (no cloud call at
upload time).  When the teacher later asks the computer to read that photo, this
is the one explicit entry: it turns the manual task into the same
``vision_direct`` single-picture flow desktop screenshots already use.  It
never touches papers that already have cards or cuts, so saved work and manual
ranges can never be replaced.
"""

from __future__ import annotations

from copy import deepcopy

from django.db import transaction
from django.http import HttpResponseNotAllowed, JsonResponse
from django.shortcuts import get_object_or_404

from . import demo
from .continue_ai_cut import ContinueCutConflict, _check_original
from .models import Paper, Question, QuestionGroup

VISION_SINGLE_FLAG = "单张图片直连看图识读（未经过版面切题），请对照原图核对。"


def start(request, paper_id):
    from .views import _body, _cloud_cut_ready, _guard, _reader_unavailable_sentence, _vision_ready, paper_json

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None or set(payload) - {"revision", "allow_cloud", "expected_mode"}:
        return JsonResponse({"error": "请求内容不正确"}, status=400)
    revision = payload.get("revision")
    if type(revision) is not int or revision < 0:
        return JsonResponse({"error": "请提供当前原卷的整数版本"}, status=400)
    if "allow_cloud" in payload and type(payload["allow_cloud"]) is not bool:
        return JsonResponse({"error": "AI 识读授权格式不正确"}, status=400)
    expected_mode = payload.get("expected_mode")
    if "expected_mode" in payload and (type(expected_mode) is not str or expected_mode != "manual"):
        return JsonResponse({"error": "原卷处理方式格式不正确"}, status=400)

    paper = get_object_or_404(Paper, pk=paper_id)
    vision_ready = _vision_ready(paper)
    cloud_ready = _cloud_cut_ready()
    try:
        with transaction.atomic():
            paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper_id)
            plan = deepcopy(paper.processing_plan or {})
            current_revision = plan.get("revision", 0)
            mode = plan.get("mode", "mineru")
            if type(current_revision) is not int or current_revision < 0 or type(mode) is not str:
                raise ContinueCutConflict("原卷处理记录不完整，请刷新或恢复原件后再试。", "invalid_plan")
            if revision != current_revision or (expected_mode is not None and expected_mode != mode):
                raise ContinueCutConflict("原卷处理方式已发生变化，请刷新后再试。", "stale_revision")
            if paper.archived:
                raise ContinueCutConflict("请先恢复已归档的资料，再整图 AI 识读。", "archived")
            if demo.is_demo(paper):
                raise ContinueCutConflict("示例资料用于练习；请使用自己的原卷。", "demo")
            if paper.kind != "image" or len(paper.pages or []) != 1:
                raise ContinueCutConflict(
                    "只有单张完整图片（没有分页、没有切过题）可以使用整图 AI 识读；这份资料请继续切题与校正。",
                    "not_single_image",
                )
            if plan.get("cut_only") or plan.get("scan_only"):
                raise ContinueCutConflict("这份资料只保留原图切题，不能整图 AI 识读。", "not_single_image")
            if mode != "manual":
                raise ContinueCutConflict("这份资料当前不在手工框题状态，不需要再次整图 AI 识读。", "wrong_mode")
            if paper.status not in {Paper.Status.READY, Paper.Status.FAILED}:
                raise ContinueCutConflict("这份资料正在处理中，请稍等或停止当前处理后再试。", "busy")
            if paper.blocks.exists() or Question.all_objects.filter(paper=paper).exists():
                raise ContinueCutConflict(
                    "这份资料已经有题卡或解析结果，整图识读不会覆盖它们；请直接核对已有题卡，或继续切题与校正。",
                    "has_questions",
                )
            if payload.get("allow_cloud") is not True:
                raise ContinueCutConflict(
                    "整图 AI 识读会把这张照片发送给已配置的看图读题模型；请明确允许本次 AI 识读。",
                    "cloud_authorization",
                )
            original_digest = _check_original(paper)
            if not vision_ready:
                raise ContinueCutConflict(
                    _reader_unavailable_sentence(paper)
                    or "还没有可用的看图读题模型，请先去「设置 → API 配置」填好密钥。",
                    "missing_reader",
                )

            next_revision = current_revision + 1
            plan.update(
                schema=1,
                mode="vision_direct",
                requested_mode="auto",
                revision=next_revision,
                cloud_authorized=True,
                auto_fallback=True,
                figure_followup=bool(cloud_ready),
                vision_single_digest=original_digest,
            )
            for key in (
                "mineru_stopped",
                "fallback_auto_manual",
                "native_book_fallback",
                "native_numbering_fallback",
                "suggested_scopes",
                "resume_split_mineru",
                "router",
                "router_plan",
                "router_reason",
                "strong_reader",
            ):
                plan.pop(key, None)
            plan["fallback_reason"] = (
                "单张图片先整图识读；MinerU 后台补原图。" if cloud_ready else "未配 MinerU，先用整张图片识读。"
            )
            group = paper.question_groups.order_by("sequence", "id").first()
            if group is None:
                group = QuestionGroup.objects.create(
                    paper=paper,
                    title=paper.display_name,
                    kind=QuestionGroup.Kind.EXAM if paper.material_type == "exam" else QuestionGroup.Kind.OTHER,
                    sequence=0,
                    page_start=1,
                    page_end=1,
                    metadata={"pages": [0], "source": "single_image"},
                )
            full_page = [{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}]
            Question.objects.create(
                paper=paper,
                group=group,
                number=1,
                section="",
                question_type="unknown",
                regions=deepcopy(full_page),
                regions_auto=deepcopy(full_page),
                start_source="single_image",
                body_mode="text",
                processing_mode="auto",
                state=Question.State.WAITING,
                flags=[VISION_SINGLE_FLAG],
            )
            paper.processing_plan = plan
            paper.status = Paper.Status.READING
            paper.error = ""
            paper.total = 1
            paper.progress = 0
            paper.save(update_fields=["processing_plan", "status", "error", "total", "progress", "updated_at"])
    except ContinueCutConflict as exc:
        paper = get_object_or_404(Paper, pk=paper_id)
        return JsonResponse({"error": str(exc), "reason": exc.reason, "paper": paper_json(paper)}, status=409)
    return JsonResponse(
        {
            "paper": paper_json(paper),
            "changed": True,
            "action": "queued_vision_direct",
            "requires_cloud": True,
            "message": "已开始整图 AI 识读：会把这张照片发给看图读题模型，读完先出待核对题卡，不会自动入库。",
        }
    )
