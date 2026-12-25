"""Human edits of a current library question, published as a new snapshot.

The library entry is never used as a mutable OCR card. A save locks its source
card, verifies that no unpublished work exists, and publishes the edited card
in the same transaction. Existing solution overlays remain on their versions.
"""

from __future__ import annotations

import hashlib
import io
import os
import re
import uuid
from copy import deepcopy
from pathlib import Path

from django.conf import settings
from django.db import OperationalError, transaction
from django.http import HttpResponse, HttpResponseNotAllowed, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from PIL import Image, ImageOps, UnidentifiedImageError

from . import library, library_solutions, prose, qtypes, source_images
from .figure_policy import CONFIRMED_NO_FIGURE, OK, candidate_key, cue_matches, figure_flag
from .models import Paper, PublishedQuestion, Question
from .textnorm import fix_symbols

MAX_QUESTION_FIGURES = 24
_PASTED_ASSET_RE = re.compile(r"^pasted-[0-9a-f]{16}\.png$")


class EditorError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _text(value, label, maximum):
    if (
        not isinstance(value, str)
        or any((ord(c) < 32 and c not in "\r\n\t") or 0xD800 <= ord(c) <= 0xDFFF for c in value)
        or len(value.encode("utf-16-le")) // 2 > maximum
    ):
        raise EditorError(f"{label}应为不超过 {maximum} 字的文字")
    return value.strip()


def _current_reason(publication, question):
    if publication.status != PublishedQuestion.Status.PUBLISHED:
        return "这道入库题已撤回或被新版替代，请打开当前版本再修改"
    if question is None:
        return "来源题卡已删除或放入回收站，请先恢复来源题卡"
    latest = question.publications.order_by("-version").first()
    if latest is None or latest.pk != publication.pk:
        return "题库已有更新的版本，请重新打开后修改"
    if question.reread_requested or question.ocr_pending or question.state not in library.REVIEWABLE_STATES:
        return "来源题正在识读或尚未完成审核，请先处理来源题卡"
    if (
        not library.approval_is_current(question)
        or library.content_hash(library.final_content(question)) != publication.content_hash
    ):
        return "来源题卡有尚未入库的修改，请先处理来源题卡，未覆盖任何内容"
    return ""


def editor_data(publication):
    question = Question.objects.select_related("paper", "group").filter(pk=publication.question_id).first()
    reason = _current_reason(publication, question)
    content = publication.content or {}
    return {
        "ok": True,
        "publication": library.publication_json(publication),
        "revision": question.content_revision if question else None,
        "content_hash": publication.content_hash,
        "body_mode": content.get("body_mode", "text"),
        "stem": content.get("stem", ""),
        "options": deepcopy(content.get("options") or {}),
        "question_type": publication.question_type,
        "figures": deepcopy(content.get("figures") or []),
        "editable": not bool(reason),
        "reason": reason,
    }


def _word_figures_dir(paper: Paper) -> Path:
    from .pipeline import paper_dir

    root = Path(settings.DATA_ROOT).resolve()
    folder = paper_dir(paper) / "word-figures"
    if any(part.is_symlink() for part in (folder.parent, folder)) or not folder.resolve().is_relative_to(root):
        raise EditorError("配图目录异常，未写入文件", 409)
    return folder


def _store_pasted_question_figure(paper: Paper, raw_bytes: bytes) -> str:
    if not raw_bytes:
        raise EditorError("图片文件为空")
    if len(raw_bytes) > library_solutions.MAX_UPLOAD_BYTES:
        raise EditorError("题目配图超过 16 MiB，请压缩后重试", 413)
    try:
        opened = Image.open(io.BytesIO(raw_bytes))
        opened.load()
    except (UnidentifiedImageError, OSError, ValueError):
        raise EditorError("请上传或粘贴有效的 PNG、JPEG 或 WebP 图片") from None
    if opened.width < 1 or opened.height < 1 or opened.width * opened.height > library_solutions.MAX_PIXELS:
        raise EditorError("图片尺寸过大或为空")
    image: Image.Image = ImageOps.exif_transpose(opened).convert(
        "RGBA" if "A" in opened.getbands() or "transparency" in opened.info else "RGB"
    )
    image = library_solutions._trim_white_border(image)
    out = io.BytesIO()
    image.save(out, format="PNG", optimize=True)
    data = out.getvalue()
    if len(data) > library_solutions.MAX_UPLOAD_BYTES:
        raise EditorError("题目配图超过 16 MiB，请压缩后重试", 413)
    folder = _word_figures_dir(paper)
    folder.mkdir(parents=True, exist_ok=True)
    name = f"pasted-{uuid.uuid4().hex[:16]}.png"
    target = folder / name
    temporary = folder / f".{name}.tmp"
    try:
        with temporary.open("xb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
    return name


def _figures(publication, question, payload):
    originals = publication.content.get("figures") or []
    if "figures" not in payload:
        if (publication.content or {}).get("body_mode") == "source_image":
            # Old image-body cards may still hold unused OCR figure metadata.
            # The published complete crop, not those hidden boxes, is edited.
            return [], []
        return deepcopy(question.figures), list(range(len(originals)))
    requested = payload["figures"]
    max_allowed = max(len(originals), MAX_QUESTION_FIGURES)
    if not isinstance(requested, list) or len(requested) > max_allowed:
        raise EditorError(f"题目配图最多 {max_allowed} 张")
    files = {figure.get("file"): index for index, figure in enumerate(originals)}
    allowed_keys = {
        "file",
        "uploaded_asset",
        "slot",
        "layout",
        "caption",
        "anchor",
        "anchor_host",
        "row_group",
        "width_mm",
        "align",
        "number",
        "span_columns",
    }
    seen_files, seen_uploaded, result, indices = set(), set(), [], []
    for value in requested:
        if (
            not isinstance(value, dict)
            or set(value) - allowed_keys
            or not isinstance(value.get("slot"), str)
            or value["slot"] not in {"stem", *library.OPTION_KEYS}
        ):
            raise EditorError("配图应提供已有图片 file 或新上传 uploaded_asset、位置 slot 及可选排法")
        layout = value.get("layout")
        if layout is not None and layout not in library.FIGURE_LAYOUTS:
            raise EditorError("配图排法应为自动、整行、左上或右上")
        uploaded_asset = value.get("uploaded_asset")
        name = value.get("file")
        if isinstance(uploaded_asset, str) and uploaded_asset:
            if not _PASTED_ASSET_RE.fullmatch(uploaded_asset) or uploaded_asset in seen_uploaded:
                raise EditorError("新上传的题目配图无效或被重复添加")
            asset_path = _word_figures_dir(question.paper) / uploaded_asset
            if asset_path.is_symlink() or not asset_path.is_file():
                raise EditorError("新上传的题目配图已失效，请重新粘贴或上传", 409)
            seen_uploaded.add(uploaded_asset)
            figure = {
                "word_asset": uploaded_asset,
                "slot": value["slot"],
                "page_idx": 0,
                "bbox": [0, 0, 0, 0],
                "source": "manual",
            }
        else:
            if not isinstance(name, str) or name not in files or name in seen_files:
                raise EditorError("配图不属于这道题，或同一张图片被重复添加")
            seen_files.add(name)
            index = files[name]
            if index >= len(question.figures):
                raise EditorError("来源配图已变化，请重新打开后修改", 409)
            figure = deepcopy(question.figures[index])
            # Geometry, provenance, cross-page pieces and label offsets stay intact.
            figure["slot"] = value["slot"]
            indices.append(index)
        if layout is not None:
            figure["layout"] = layout
        if "width_mm" in value:
            try:
                width_mm = library.clean_figure_width_mm(value.get("width_mm"))
            except ValueError as error:
                raise EditorError(str(error)) from None
            if width_mm is not None:
                figure["width_mm"] = width_mm
            else:
                figure.pop("width_mm", None)
        if "caption" in value:
            try:
                caption = library.clean_figure_caption(value["caption"])
            except ValueError as error:
                raise EditorError(str(error)) from None
            if caption:
                figure["caption"] = caption
            else:
                figure.pop("caption", None)
        if "number" in value:
            try:
                number = library.clean_figure_number(value.get("number"))
            except ValueError as error:
                raise EditorError(str(error)) from None
            if number:
                figure["number"] = number
            else:
                figure.pop("number", None)
        if "span_columns" in value:
            raw_span = value.get("span_columns")
            if not isinstance(raw_span, bool):
                raise EditorError("配图跨栏开关应为 true 或 false")
            if raw_span and value["slot"] == "stem":
                figure["span_columns"] = True
            else:
                figure.pop("span_columns", None)
        if value["slot"] != "stem":
            figure.pop("anchor", None)
            figure.pop("anchor_host", None)
            figure.pop("row_group", None)
            figure.pop("align", None)
        else:
            if "align" in value:
                try:
                    align = library.clean_figure_align(value.get("align"))
                except ValueError as error:
                    raise EditorError(str(error)) from None
                if align and figure.get("layout") not in {"left", "right"}:
                    figure["align"] = align
                else:
                    figure.pop("align", None)
            elif figure.get("layout") in {"left", "right"}:
                figure.pop("align", None)
            if "anchor" in value:
                raw_anchor = value.get("anchor")
                if raw_anchor is None:
                    anchor = ""
                else:
                    try:
                        anchor = library.clean_figure_anchor(raw_anchor)
                    except ValueError as error:
                        raise EditorError(str(error)) from None
                if anchor:
                    figure["anchor"] = anchor
                    figure["anchor_host"] = "analysis" if value.get("anchor_host") == "analysis" else "stem"
                else:
                    figure.pop("anchor", None)
                    figure.pop("anchor_host", None)
            if "row_group" in value:
                raw_group = value.get("row_group")
                if raw_group is None:
                    row_group = ""
                else:
                    try:
                        row_group = library.clean_figure_row_group(raw_group)
                    except ValueError as error:
                        raise EditorError(str(error)) from None
                if row_group:
                    figure["row_group"] = row_group
                else:
                    figure.pop("row_group", None)
        result.append(figure)
    return result, indices


def _verify_retained_assets(publication, question, indices):
    root = Path(settings.DATA_ROOT)
    folder = root / "library" / str(publication.pk)

    def check_path(path):
        if (
            path.is_symlink()
            or not path.resolve().is_relative_to(root.resolve())
            or any(parent.is_symlink() for parent in path.parents if parent != root.parent)
        ):
            raise EditorError("配图目录异常，未覆盖原题", 409)

    for index in indices:
        name = (publication.content.get("figures") or [])[index].get("file", "")
        if not isinstance(name, str) or not re.fullmatch(r"figure-\d{1,4}\.png", name):
            raise EditorError("入库配图文件不正确，请从来源题卡重新设置配图", 409)
        stored = folder / name
        check_path(stored)
        # A missing cache is recreated by figure_file; validate its directory
        # before that helper can write a newly cropped image.
        check_path(root / str(question.paper_id) / "figures")
        original = library.figure_file(question, index)
        check_path(original)
        if hashlib.sha256(stored.read_bytes()).digest() != hashlib.sha256(original.read_bytes()).digest():
            raise EditorError("来源配图已变化，请先核对来源题卡，未覆盖原题", 409)


def _review_figures(question, previous_figures, now, *, agent: str = ""):
    existing_source = (question.figure_review or {}).get("source")
    if question.figures == previous_figures:
        if agent and existing_source in {"human", "ai"}:
            return
        if not agent and existing_source == "human":
            # A no-op does not change the confirmed-no-figure identity timestamp.
            return
    available = {key for figure in question.figure_candidates or [] if (key := candidate_key(figure))}
    selected = set()
    for figure in question.figures:
        for part in [figure, *(figure.get("parts") or [])]:
            key = part.get("candidate_key") or candidate_key(part)
            if key in available:
                selected.add(key)
    ignored = sorted(available - selected)
    source = "ai" if agent else "human"
    owner = f"助手 {agent}" if agent else "人工"
    if agent:
        signals = ["ai_figure"] if question.figures else ["ai_confirmed_no_figure"]
    else:
        signals = ["manual_figure"] if question.figures else ["human_confirmed_no_figure"]
    question.figure_review = {
        "status": OK if question.figures else CONFIRMED_NO_FIGURE,
        "source": source,
        "reason": f"题库编辑时{owner}确认配图" if question.figures else f"题库编辑时{owner}确认无图",
        "signals": signals,
        "cue_matches": cue_matches(question.stem, question.options),
        "ignored_candidates": ignored,
        "excluded_count": len(ignored),
        "confirmed_at": now.isoformat(),
    }


def save(publication, payload):
    allowed = {
        "revision",
        "content_hash",
        "stem",
        "options",
        "question_type",
        "body_mode",
        "figures",
        "regions",
        "agent",
    }
    required = {"revision", "content_hash", "stem", "options", "question_type"}
    if not isinstance(payload, dict) or set(payload) - allowed or not required <= set(payload):
        raise EditorError("请提供原题版本、题干、选项和题型；答案解析请在解析编辑器修改")
    agent_raw = payload.get("agent")
    agent = ""
    if agent_raw is not None:
        if not isinstance(agent_raw, str) or not agent_raw.strip() or len(agent_raw.strip()) > 40:
            raise EditorError("助手名称需为 1–40 个字符")
        agent = " ".join(agent_raw.split())
    if (
        type(payload["revision"]) is not int
        or payload["revision"] < 0
        or not isinstance(payload["content_hash"], str)
        or not re.fullmatch(r"[a-f0-9]{64}", payload["content_hash"])
    ):
        raise EditorError("原题版本不正确，请重新打开题目")
    stem = _text(payload["stem"], "题干", 20000)
    options = payload["options"]
    if not isinstance(options, dict) or set(options) - set(library.OPTION_KEYS):
        raise EditorError("选项只能使用 A–H")
    options = {key: _text(value, "选项", 4000) for key, value in options.items()}
    kind = payload["question_type"]
    mode = payload.get("body_mode", (publication.content or {}).get("body_mode", "text"))
    if not isinstance(mode, str) or mode not in {"text", "source_image"} or (mode == "text" and not stem):
        raise EditorError("文字题的题干不能为空，原图题请保留原图正文形式")
    allowed_types = qtypes.TYPES if mode == "source_image" else qtypes.DECIDED_TYPES
    if not isinstance(kind, str) or kind not in allowed_types:
        raise EditorError("请选择单选、多选、填空、判断或解答题")

    # Match publish's lock order. An OCR completion or a second editor cannot
    # slip between validating the source and publishing the human edit.
    with transaction.atomic():
        try:
            paper = Paper.objects.select_for_update().get(pk=publication.paper_id)
            question = (
                Question.objects.select_for_update()
                .select_related("paper", "group")
                .get(pk=publication.question_id, paper=paper)
            )
            publication = PublishedQuestion.objects.select_for_update().get(pk=publication.pk)
        except (Paper.DoesNotExist, Question.DoesNotExist):
            raise EditorError("来源题卡已删除或放入回收站，请先恢复来源题卡", 409) from None
        reason = _current_reason(publication, question)
        if reason:
            raise EditorError(reason, 409)
        if payload["revision"] != question.content_revision or payload["content_hash"] != publication.content_hash:
            raise EditorError("题目已在其他窗口修改，请重新载入；本次文字未覆盖原题", 409)
        figures, indices = _figures(publication, question, payload)
        if mode == "source_image" and figures:
            raise EditorError("完整原图正文已经包含配图，不应另加重复的配图")
        if "regions" in payload:
            from .pipeline import PageStore

            if not source_images.valid_regions(paper, payload["regions"]):
                raise EditorError("请选择原卷上 1–12 段有效范围")
            regions = [{"page_idx": part["page_idx"], "bbox": part["bbox"]} for part in payload["regions"]]
            if len({(part["page_idx"], *part["bbox"]) for part in regions}) != len(regions):
                raise EditorError("原卷范围中有重复的选框")
            # Check the selected pages before publishing their ranges as source evidence.
            store = PageStore(paper)
            try:
                for page_idx in {part["page_idx"] for part in regions}:
                    store.load(page_idx)
            except (OSError, KeyError, IndexError, ValueError, RuntimeError) as error:
                raise EditorError("新范围的原卷页暂时无法打开，请检查原卷后重试", 409) from error
            question.regions = regions
        _verify_retained_assets(publication, question, indices)
        previous_figures = deepcopy(question.figures)
        tidied = prose.tidy_fields(
            {
                "stem": fix_symbols(stem),
                "options": {key: fix_symbols(value) for key, value in options.items() if value},
                "question_type": kind,
            },
            origin=question.origin,
        )
        previous_stem = question.stem or ""
        question.stem, question.options = tidied["stem"].strip(), tidied["options"]
        # The explicitly selected type wins over a printed '(多选)' prefix.
        question.question_type = kind
        question.origin = tidied["origin"]
        if mode == "text" and figures:
            figures = library.rebind_figure_anchors_after_stem_edit(previous_stem, question.stem, figures)
        question.body_mode, question.figures = mode, figures
        if mode == "text" and not question.stem:
            raise EditorError("整理格式后的题干不能为空")
        if mode == "source_image" and not source_images.body_valid(question):
            raise EditorError("原卷裁片已缺失，请先修复来源题卡", 409)
        now = timezone.now()
        _review_figures(question, previous_figures, now, agent=agent)
        question.flags = [flag for flag in question.flags or [] if "截图" in flag and not figure_flag(flag)]
        question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
        question.error, question.text_source = "", ("assistant" if agent else "human")
        question.edited, question.type_locked = True, True
        question.reread_requested, question.ocr_pending, question.ocr_suggestion = False, False, {}
        question.content_revision += 1
        library.approve(question, now=now, source=("ai" if agent else "human"), agent=agent)
        question.save()
        # 上传/粘贴的新配图不改 content_hash 的几何字段（slot/bbox/source 与旧图相同）
        # 时，publish 会沿用旧快照导致新图没有冻进题库版本；有新上传图就强制出新版本。
        has_uploaded_figures = any(
            isinstance(item, dict) and str(item.get("uploaded_asset") or "").strip()
            for item in (payload.get("figures") or [])
        )
        updated, created = library.publish(question, force_new_version=has_uploaded_figures)
        # 只改配图排法/位置/同行分组时 content_hash 不变，publish 会沿用旧快照；把显示元数据补进去。
        library.sync_figure_display_metadata(updated, library.final_content(question))
        return updated, created, question.content_revision


@csrf_exempt
def question_editor(request, publication_id):
    if request.method not in {"GET", "POST"}:
        return HttpResponseNotAllowed(["GET", "POST"])
    from .views import _body, _guard

    if request.method == "POST":
        rejected = _guard(request)
        if rejected is not None:
            return rejected
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    try:
        if request.method == "GET":
            return JsonResponse(editor_data(publication))
        publication, created, revision = save(publication, _body(request))
        from . import formula_lint

        content = publication.content if isinstance(publication.content, dict) else {}
        formula_warnings = formula_lint.lint_question_fields(
            stem=str(content.get("stem") or ""),
            options=content.get("options") if isinstance(content.get("options"), dict) else {},
            body_mode=str(content.get("body_mode") or "text"),
        )
        body = {
            "ok": True,
            "created": created,
            "publication": library.publication_json(publication),
            "revision": revision,
            "content_hash": publication.content_hash,
        }
        if formula_warnings:
            body["formula_warnings"] = formula_warnings
        return JsonResponse(body, status=201 if created else 200)
    except EditorError as error:
        return JsonResponse({"error": str(error)}, status=error.status)
    except (OSError, ValueError, OperationalError):
        # Do not expose paths, and do not partially save a card if publishing
        # its assets fails. The exception leaves save's atomic block first.
        return JsonResponse({"error": "保存未完成，原题和历史版本均保留；请重新载入或修复来源图片后再试"}, status=409)


@csrf_exempt
def question_figure_upload(request, publication_id):
    """Upload or paste a new figure staged for a published question edit."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    from .views import _guard

    rejected = _guard(request, json_body=False)
    if rejected is not None:
        return rejected
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    question = Question.objects.select_related("paper").filter(pk=publication.question_id).first()
    reason = _current_reason(publication, question)
    if reason or question is None:
        return JsonResponse({"error": reason or "来源题卡不可用，无法添加配图"}, status=409)
    upload = request.FILES.get("image")
    if upload is None:
        return JsonResponse({"error": "请选择或粘贴一张图片"}, status=400)
    raw_slot = str(request.POST.get("slot") or "stem").strip()
    slot = raw_slot if raw_slot in {"stem", *library.OPTION_KEYS} else "stem"
    try:
        name = _store_pasted_question_figure(question.paper, upload.read())
    except EditorError as error:
        return JsonResponse({"error": str(error)}, status=error.status)
    return JsonResponse(
        {
            "ok": True,
            "figure": {
                "file": "",
                "uploaded_asset": name,
                "slot": slot,
                "layout": "auto",
                "caption": "",
                "anchor": "",
                "anchor_host": "stem",
                "row_group": "",
                "url": f"/api/library/{publication.pk}/staged-question-figures/{name}",
            },
        },
        status=201,
    )


def staged_question_figure(request, publication_id, name: str):
    """Serve a newly staged pasted/uploaded question figure for live preview."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    if not _PASTED_ASSET_RE.fullmatch(str(name or "")):
        return JsonResponse({"error": "配图名称不正确"}, status=404)
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    question = Question.objects.select_related("paper").filter(pk=publication.question_id).first()
    if question is None:
        return JsonResponse({"error": "题目不存在"}, status=404)
    try:
        target = _word_figures_dir(question.paper) / name
    except EditorError as error:
        return JsonResponse({"error": str(error)}, status=error.status)
    if target.is_symlink() or not target.is_file():
        return JsonResponse({"error": "配图不存在"}, status=404)
    response = HttpResponse(target.read_bytes(), content_type="image/png")
    response["Cache-Control"] = "no-store"
    return response


@csrf_exempt
def draft_question_figure_upload(request, question_id):
    """Upload or paste a new figure directly onto a draft review question card."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    from . import views

    rejected = views._guard(request, json_body=False)
    if rejected is not None:
        return rejected
    question = get_object_or_404(Question.objects.select_related("paper", "group"), pk=question_id)
    upload = request.FILES.get("image")
    if upload is None:
        return JsonResponse({"error": "请选择或粘贴一张图片"}, status=400)
    raw_replace = request.POST.get("replace_index")
    replace_index = None
    if raw_replace not in (None, ""):
        try:
            replace_index = int(raw_replace)
        except (TypeError, ValueError):
            return JsonResponse({"error": "要替换的配图序号不正确"}, status=400)
        if replace_index < 0:
            return JsonResponse({"error": "要替换的配图序号不正确"}, status=400)
        if replace_index >= len(question.figures or []):
            return JsonResponse({"error": "要替换的配图不存在，请刷新后重试"}, status=409)
    valid_slots = {"stem", *library.OPTION_KEYS}
    raw_slot = str(request.POST.get("slot") or "").strip()
    slot = raw_slot if raw_slot in valid_slots else ""
    try:
        if replace_index is None and len(question.figures or []) >= MAX_QUESTION_FIGURES:
            raise EditorError(f"题目配图最多 {MAX_QUESTION_FIGURES} 张")
        name = _store_pasted_question_figure(question.paper, upload.read())
    except EditorError as error:
        return JsonResponse({"error": str(error)}, status=error.status)
    with transaction.atomic():
        question = Question.objects.select_for_update().select_related("paper", "group").get(pk=question.pk)
        previous_figures = deepcopy(question.figures or [])
        figures = list(previous_figures)
        if replace_index is None:
            figures.append(
                {
                    "word_asset": name,
                    "slot": slot or "stem",
                    "page_idx": 0,
                    "bbox": [0, 0, 0, 0],
                    "source": "manual",
                    "layout": "auto",
                }
            )
        else:
            if replace_index >= len(figures):
                return JsonResponse({"error": "要替换的配图不存在，请刷新后重试"}, status=409)
            old = previous_figures[replace_index] if isinstance(previous_figures[replace_index], dict) else {}
            replacement_slot = slot or str(old.get("slot") or "stem")
            if replacement_slot not in valid_slots:
                replacement_slot = "stem"
            replacement = {
                "word_asset": name,
                "slot": replacement_slot,
                "page_idx": 0,
                "bbox": [0, 0, 0, 0],
                "source": "manual",
            }
            for key in (
                "layout",
                "caption",
                "number",
                "width_mm",
                "align",
                "anchor",
                "anchor_host",
                "row_group",
                "span_columns",
            ):
                if key in old:
                    replacement[key] = deepcopy(old[key])
            if replacement_slot != "stem":
                for key in ("align", "anchor", "anchor_host", "row_group", "span_columns"):
                    replacement.pop(key, None)
            replacement.setdefault("layout", "auto")
            figures[replace_index] = replacement
        question.figures = figures
        now = timezone.now()
        _review_figures(question, previous_figures, now)
        question.flags = [flag for flag in question.flags or [] if not figure_flag(flag)]
        if question.approved:
            views._clear_approval(question)
        if question.state in {Question.State.YELLOW, Question.State.RED}:
            question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
        question.edited = True
        question.content_revision += 1
        question.save(
            update_fields=[
                "figures",
                "figure_review",
                "flags",
                "state",
                "approved",
                "approved_at",
                "approved_content_hash",
                "approval_source",
                "approval_agent",
                "edited",
                "content_revision",
                "updated_at",
            ]
        )
    return JsonResponse({"ok": True, "question": views.question_json(question)}, status=201)
