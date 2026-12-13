"""Built-in offline whiteboard storage & restrained Companion Learning Agent.

Whiteboard canvases use the vendored MIT ``js-draw`` engine in WebView2 / browser
and store vector SVG + optional PNG preview locally under
``<DATA_ROOT>/whiteboards/<board_id>/``.

The right-side Companion Learning Agent observes solving progress via local
telemetry first (zero API calls), and only invokes the user's explicitly
configured vision-capable API when requested or when restrained auto-watch
is explicitly enabled by the user.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import io
import json
import logging
import os
import re
import shutil
import uuid
from pathlib import Path
from typing import Any

from django.conf import settings
from django.http import HttpRequest, HttpResponse, HttpResponseNotAllowed, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from PIL import Image, ImageOps, UnidentifiedImageError

from . import intake_agent_settings, library, library_ai_settings, library_solutions, provider_catalog, qtypes
from .models import PublishedQuestion, WhiteboardBoard

logger = logging.getLogger("core.whiteboard")

MAX_SVG_BYTES = 16 * 1024 * 1024
MAX_PREVIEW_BYTES = 12 * 1024 * 1024
MAX_PREVIEW_PIXELS = 24_000_000
MAX_VLM_SNAPSHOT_EDGE = 1600
MAX_TITLE_CHARS = 200
MAX_USER_MESSAGE_CHARS = 600
MAX_COMPANION_TIPS = 12

VALID_PAPER_STYLES = frozenset(WhiteboardBoard.PaperStyle.values)
VALID_TRIGGERS = frozenset(
    {"auto_pause", "auto_erase", "auto_milestone", "manual_check", "hint_step", "user_question"}
)
AUTO_TRIGGERS = frozenset({"auto_pause", "auto_erase", "auto_milestone"})

_DATA_URL_PNG_RE = re.compile(r"^data:image/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
_SVG_SCRIPT_RE = re.compile(r"<script\b[^>]*>.*?</script>", re.IGNORECASE | re.DOTALL)
_SVG_HANDLER_RE = re.compile(r"""\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.IGNORECASE)
_SVG_JS_HREF_RE = re.compile(r"""((?:xlink:)?href\s*=\s*["'])\s*javascript:[^"']*""", re.IGNORECASE)
_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)

HINT_LEVEL_LABELS = {
    1: "方向提示（不剧透）",
    2: "关键一步 / 辅助线",
    3: "局部核对与纠错",
    4: "完整思路对照",
}


class WhiteboardError(ValueError):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _guard(request: HttpRequest, *, json_body: bool = True) -> JsonResponse | None:
    from . import views

    return views._guard(request, json_body=json_body)


def _json_body(request: HttpRequest) -> dict[str, Any]:
    raw = request.body or b""
    if not raw:
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise WhiteboardError("请求体不是有效的 JSON") from exc
    if not isinstance(parsed, dict):
        raise WhiteboardError("请求体必须是 JSON 对象")
    return parsed


def _board_dir(board_id: uuid.UUID | str) -> Path:
    root = Path(settings.DATA_ROOT)
    folder = root / "whiteboards" / str(board_id)
    if any(part.is_symlink() for part in (folder.parent, folder)) or not folder.resolve().is_relative_to(
        root.resolve()
    ):
        raise WhiteboardError("白板目录路径异常，已拒绝访问", 409)
    return folder


def _atomic_write(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.parent / f".{target.name}.{uuid.uuid4().hex[:8]}.tmp"
    try:
        with tmp.open("wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, target)
    finally:
        tmp.unlink(missing_ok=True)


def sanitize_svg(raw_svg: str) -> str:
    """Ensure saved SVG is valid UTF-8 markup without embedded scripts."""
    text = str(raw_svg or "").strip()
    if not text:
        return ""
    encoded = text.encode("utf-8")
    if len(encoded) > MAX_SVG_BYTES:
        raise WhiteboardError("白板矢量内容超过 16 MiB 上限，请精简后再保存", 413)
    lower = text.lstrip().lower()
    if not lower.startswith(("<svg", "<?xml")):
        raise WhiteboardError("白板内容必须是有效的 SVG 格式")
    cleaned = _SVG_SCRIPT_RE.sub("", text)
    cleaned = _SVG_HANDLER_RE.sub("", cleaned)
    cleaned = _SVG_JS_HREF_RE.sub(r"\1#", cleaned)
    return cleaned


def decode_image_data_url(data_url: str, *, max_bytes: int = MAX_PREVIEW_BYTES) -> Image.Image:
    """Decode and verify a base64 PNG/JPEG/WEBP data URL into a PIL Image."""
    raw = str(data_url or "").strip()
    match = _DATA_URL_PNG_RE.match(raw)
    if not match:
        raise WhiteboardError("图片格式不正确，仅支持 PNG/JPEG/WEBP Data URL")
    b64_payload = re.sub(r"\s+", "", match.group(1))
    if len(b64_payload) > int(max_bytes * 1.4):
        raise WhiteboardError("白板截图体积过大，请缩小后重试", 413)
    try:
        binary = base64.b64decode(b64_payload, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise WhiteboardError("图片 base64 解码失败") from exc
    if len(binary) > max_bytes:
        raise WhiteboardError("白板截图体积超过限制", 413)
    try:
        img = Image.open(io.BytesIO(binary))
        img.load()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise WhiteboardError("无法解析白板图片内容") from exc
    if img.width < 1 or img.height < 1 or img.width * img.height > MAX_PREVIEW_PIXELS:
        raise WhiteboardError("白板图片尺寸超出允许范围")
    return ImageOps.exif_transpose(img)


def _read_svg(board: WhiteboardBoard) -> str:
    path = _board_dir(board.pk) / "scene.svg"
    if not path.is_file() or path.is_symlink():
        return ""
    try:
        if path.stat().st_size > MAX_SVG_BYTES:
            return ""
        return path.read_text(encoding="utf-8")
    except OSError:
        return ""


def _write_svg(board: WhiteboardBoard, svg_text: str) -> None:
    folder = _board_dir(board.pk)
    target = folder / "scene.svg"
    cleaned = sanitize_svg(svg_text)
    if not cleaned:
        target.unlink(missing_ok=True)
        return
    _atomic_write(target, cleaned.encode("utf-8"))


def _write_preview_png(board: WhiteboardBoard, data_url: str) -> str:
    img = decode_image_data_url(data_url)
    rgba_or_rgb = img.convert("RGBA" if "A" in img.getbands() else "RGB")
    buf = io.BytesIO()
    rgba_or_rgb.save(buf, format="PNG", optimize=True)
    raw = buf.getvalue()
    if len(raw) > MAX_PREVIEW_BYTES:
        raise WhiteboardError("压缩后的白板预览图仍超过 12 MiB", 413)
    _atomic_write(_board_dir(board.pk) / "preview.png", raw)
    return hashlib.sha256(raw).hexdigest()[:16]


def _preview_url(board: WhiteboardBoard) -> str:
    if not board.has_preview:
        return ""
    stamp = int(board.updated_at.timestamp()) if board.updated_at else 0
    return f"/api/whiteboards/{board.pk}/preview.png?v={stamp}"


def _extract_reference_solution(pub_data: dict[str, Any]) -> dict[str, Any]:
    """Extract reference answer & analysis for hidden judging or explicit reveal."""
    raw_sol = pub_data.get("solution")
    sol: dict[str, Any] | None = raw_sol if isinstance(raw_sol, dict) else None
    raw_content = pub_data.get("content")
    content: dict[str, Any] = raw_content if isinstance(raw_content, dict) else {}
    raw_ai = pub_data.get("ai_answer")
    ai_ans: dict[str, Any] | None = raw_ai if isinstance(raw_ai, dict) else None

    if sol and (str(sol.get("answer") or "").strip() or str(sol.get("analysis") or "").strip() or sol.get("figures")):
        return {
            "source": "human",
            "source_label": "题库已保存解析",
            "answer": str(sol.get("answer") or "").strip(),
            "analysis": str(sol.get("analysis") or "").strip(),
            "figures": sol.get("figures") or [],
        }
    orig_ans = str(content.get("answer") or "").strip()
    orig_ana = str(content.get("analysis") or "").strip()
    if orig_ans or orig_ana:
        return {
            "source": "origin",
            "source_label": "原卷参考答案",
            "answer": orig_ans,
            "analysis": orig_ana,
            "figures": [],
        }
    if isinstance(ai_ans, dict) and (
        str(ai_ans.get("answer") or "").strip() or str(ai_ans.get("analysis") or "").strip()
    ):
        return {
            "source": "ai",
            "source_label": "AI 参考解析（未核对）",
            "answer": str(ai_ans.get("answer") or "").strip(),
            "analysis": str(ai_ans.get("analysis") or "").strip(),
            "figures": [],
        }
    return {"source": "", "source_label": "", "answer": "", "analysis": "", "figures": []}


def _question_payload_for_whiteboard(publication: PublishedQuestion | None) -> dict[str, Any] | None:
    if publication is None:
        return None
    pub = library.publication_json(publication, include_tag_details=True)
    content = dict(pub.get("content") or {})
    ref_solution = _extract_reference_solution(pub)
    # Strip answer/analysis from the default visible stem payload to avoid accidental spoilers;
    # keep them inside ``reference_solution`` so the UI only displays them on explicit Level-4 reveal.
    visible_content = {k: v for k, v in content.items() if k not in {"answer", "analysis"}}
    return {
        "id": pub["id"],
        "short_id": pub.get("short_id") or "",
        "number": pub.get("number"),
        "display_name": pub.get("display_name") or "",
        "source_filename": pub.get("source_filename") or "",
        "origin": pub.get("origin") or "",
        "page": pub.get("page"),
        "question_type": pub.get("question_type") or "other",
        "question_type_label": qtypes.label(pub.get("question_type") or "other"),
        "content": visible_content,
        "tags": pub.get("tags") or [],
        "note": pub.get("note") or "",
        "has_reference_solution": bool(
            ref_solution["answer"] or ref_solution["analysis"] or ref_solution["figures"]
        ),
        "reference_solution": ref_solution,
    }


def _board_summary_json(board: WhiteboardBoard) -> dict[str, Any]:
    return {
        "id": str(board.pk),
        "publication_id": str(board.publication_id) if board.publication_id else None,
        "title": board.title,
        "paper_style": board.paper_style,
        "stroke_count": int(board.stroke_count or 0),
        "has_preview": bool(board.has_preview),
        "preview_url": _preview_url(board),
        "created_at": board.created_at.isoformat() if board.created_at else "",
        "updated_at": board.updated_at.isoformat() if board.updated_at else "",
    }


def _board_detail_json(board: WhiteboardBoard, *, include_question: bool = True) -> dict[str, Any]:
    data = _board_summary_json(board)
    data["svg"] = _read_svg(board)
    data["companion_state"] = board.companion_state if isinstance(board.companion_state, dict) else {}
    if include_question:
        pub = board.publication
        data["question"] = _question_payload_for_whiteboard(pub)
        if pub is not None:
            siblings = WhiteboardBoard.objects.filter(publication_id=pub.pk).order_by("created_at", "id")
            data["siblings"] = [_board_summary_json(row) for row in siblings]
        else:
            standalone_siblings = WhiteboardBoard.objects.filter(publication__isnull=True).order_by(
                "-updated_at", "-created_at"
            )[:30]
            data["siblings"] = [_board_summary_json(row) for row in standalone_siblings] or [_board_summary_json(board)]
    return data


def _default_board_title(publication: PublishedQuestion | None) -> str:
    if publication is None:
        return timezone.localtime(timezone.now()).strftime("自由白板 · %m-%d %H:%M")
    count = WhiteboardBoard.objects.filter(publication_id=publication.pk).count()
    today = timezone.localtime(timezone.now()).strftime("%m-%d")
    if count == 0:
        return f"草稿 1 · {today}"
    return f"重做 {count + 1} · {today}"


def _resolve_publication(raw_id: Any) -> PublishedQuestion | None:
    text = str(raw_id or "").strip()
    if not text:
        return None
    try:
        uid = uuid.UUID(text)
    except ValueError as exc:
        raise WhiteboardError("题目编号格式不正确") from exc
    pub = PublishedQuestion.objects.filter(pk=uid).first()
    if pub is None:
        raise WhiteboardError("未找到对应的入库题目", 404)
    return pub


@csrf_exempt
def boards_view(request: HttpRequest) -> HttpResponse:
    """GET: list boards (optionally filtered by publication_id). POST: create board."""
    if request.method == "GET":
        raw_pub = (request.GET.get("publication_id") or "").strip()
        standalone = (request.GET.get("standalone") or "").strip() == "1"
        qs = WhiteboardBoard.objects.all()
        if raw_pub:
            try:
                uid = uuid.UUID(raw_pub)
            except ValueError:
                return JsonResponse({"ok": False, "error": "题目编号格式不正确"}, status=400)
            qs = qs.filter(publication_id=uid).order_by("created_at", "id")
        elif standalone:
            qs = qs.filter(publication__isnull=True).order_by("-updated_at", "-created_at")
        else:
            qs = qs.order_by("-updated_at", "-created_at")[:80]
        items = [_board_summary_json(row) for row in qs]
        return JsonResponse({"ok": True, "count": len(items), "boards": items})

    if request.method == "POST":
        rejected = _guard(request)
        if rejected:
            return rejected
        try:
            payload = _json_body(request)
            publication = _resolve_publication(payload.get("publication_id"))
            paper_style = str(payload.get("paper_style") or WhiteboardBoard.PaperStyle.GRID).strip()
            if paper_style not in VALID_PAPER_STYLES:
                raise WhiteboardError("纸张底纹只能是 blank、grid、dot 或 ruled")
            title = str(payload.get("title") or "").strip()[:MAX_TITLE_CHARS] or _default_board_title(publication)
            # Reuse existing latest board when caller requests ensure_latest=True
            if bool(payload.get("ensure_latest")) and publication is not None:
                existing = (
                    WhiteboardBoard.objects.filter(publication_id=publication.pk)
                    .order_by("-updated_at", "-created_at")
                    .first()
                )
                if existing is not None:
                    return JsonResponse({"ok": True, "created": False, "board": _board_detail_json(existing)})
            board = WhiteboardBoard.objects.create(
                publication=publication,
                title=title,
                paper_style=paper_style,
            )
            if payload.get("svg"):
                _write_svg(board, str(payload["svg"]))
            return JsonResponse({"ok": True, "created": True, "board": _board_detail_json(board)}, status=201)
        except WhiteboardError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)

    return HttpResponseNotAllowed(["GET", "POST"])


@csrf_exempt
def board_detail_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """GET: load board + question. PUT/PATCH: save scene/meta. DELETE: delete board."""
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)

    if request.method == "GET":
        return JsonResponse({"ok": True, "board": _board_detail_json(board)})

    if request.method in {"PUT", "PATCH"}:
        rejected = _guard(request)
        if rejected:
            return rejected
        try:
            payload = _json_body(request)
            update_fields: list[str] = ["updated_at"]
            if "title" in payload:
                title = str(payload.get("title") or "").strip()[:MAX_TITLE_CHARS]
                if title:
                    board.title = title
                    update_fields.append("title")
            if "paper_style" in payload:
                paper_style = str(payload.get("paper_style") or "").strip()
                if paper_style not in VALID_PAPER_STYLES:
                    raise WhiteboardError("纸张底纹只能是 blank、grid、dot 或 ruled")
                board.paper_style = paper_style
                update_fields.append("paper_style")
            if "stroke_count" in payload:
                try:
                    stroke_count = max(0, min(1_000_000, int(payload["stroke_count"])))
                except (TypeError, ValueError) as exc:
                    raise WhiteboardError("笔迹计数必须是非负整数") from exc
                board.stroke_count = stroke_count
                update_fields.append("stroke_count")
            if "svg" in payload:
                _write_svg(board, str(payload.get("svg") or ""))
            if "preview_data_url" in payload and payload.get("preview_data_url"):
                _write_preview_png(board, str(payload["preview_data_url"]))
                board.has_preview = True
                update_fields.append("has_preview")
            board.save(update_fields=list(dict.fromkeys(update_fields)))
            return JsonResponse({"ok": True, "board": _board_summary_json(board)})
        except WhiteboardError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)

    if request.method == "DELETE":
        rejected = _guard(request, json_body=False)
        if rejected:
            return rejected
        folder = _board_dir(board.pk)
        board.delete()
        shutil.rmtree(folder, ignore_errors=True)
        return JsonResponse({"ok": True})

    return HttpResponseNotAllowed(["GET", "PUT", "PATCH", "DELETE"])


def board_preview_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    board = get_object_or_404(WhiteboardBoard, pk=board_id)
    path = _board_dir(board.pk) / "preview.png"
    if not path.is_file() or path.is_symlink():
        return JsonResponse({"ok": False, "error": "该白板尚无预览图"}, status=404)
    response = HttpResponse(path.read_bytes(), content_type="image/png")
    response["Cache-Control"] = "no-store"
    return response


@csrf_exempt
def save_as_solution_image_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """Save the current whiteboard PNG as a versioned solution figure on its bound question."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)
    if board.publication is None:
        return JsonResponse({"ok": False, "error": "自由白板未绑定具体题目，请直接下载 PNG/SVG"}, status=400)
    try:
        payload = _json_body(request)
        raw_url = str(payload.get("snapshot_data_url") or "").strip()
        if raw_url:
            image = decode_image_data_url(raw_url)
        else:
            preview_path = _board_dir(board.pk) / "preview.png"
            if not preview_path.is_file():
                raise WhiteboardError("请先在白板上写字后再保存为解析配图")
            image = Image.open(preview_path)
            image.load()
        figure = library_solutions._store_image(board.publication, image)
        base_solution = None
        try:
            base_solution = library_solutions.selected(board.publication)
        except library_solutions.SolutionError:
            base_solution = None
        existing_figures = list(base_solution.figures) if base_solution else []
        if len(existing_figures) >= library_solutions.MAX_FIGURES:
            raise WhiteboardError(f"该题解析配图已达上限（{library_solutions.MAX_FIGURES} 张），请先在解析编辑器中整理")
        new_entry = {
            "id": figure["id"],
            "display_width": figure["display_width"],
            "layout": "block",
            "position": "after",
            "paragraph": 0,
        }
        row = library_solutions.save(
            board.publication,
            {
                "answer": base_solution.answer if base_solution else "",
                "analysis": base_solution.analysis if base_solution else "",
                "figures": [*existing_figures, new_entry],
                "base_revision": str(base_solution.pk) if base_solution else None,
                "sync_library": True,
            },
        )
        return JsonResponse(
            {
                "ok": True,
                "figure": figure,
                "solution_id": str(row.pk),
                "message": "已保存为本题解析板书配图（保留原有文字与历史版本）",
            }
        )
    except (WhiteboardError, library_solutions.SolutionError) as exc:
        status = getattr(exc, "status", 400)
        return JsonResponse({"ok": False, "error": str(exc)}, status=status)


# ---------------------------------------------------------------------------
# Restrained Companion Learning Agent (右侧克制型伴学 Agent)
# ---------------------------------------------------------------------------


def _resolve_companion_config() -> tuple[dict[str, Any] | None, str, dict[str, Any]]:
    """Resolve the active AI engine for the Companion Learning Agent.

    Priority:
      1. The dedicated reasoning engine configured in Settings (``intake_agent_settings``),
         which already falls back to the answer API when no separate reasoning engine is saved.
      2. Explicit fallback to the verified answer API (``library_ai_settings``) if the user
         switched the reasoning engine without testing it yet while the answer API is verified.
    """
    intake_cfg = intake_agent_settings.load()
    if intake_cfg.get("ready") is True:
        source_kind = "reasoning" if intake_cfg.get("source") == "agent" else "answer"
        return intake_cfg, source_kind, intake_cfg

    answer_status = library_ai_settings.public_status()
    if answer_status.get("api_ready") is True:
        return library_ai_settings._load(), "answer", answer_status

    return None, "", intake_cfg


def companion_status_payload() -> dict[str, Any]:
    """Read-only API readiness summary for the Companion Learning Agent."""
    config, source_kind, fallback_meta = _resolve_companion_config()
    if config is not None:
        provider = str(config.get("provider") or "")
        provider_label = provider_catalog.PROVIDER_NAMES.get(provider, provider)
        model = str(config.get("resolved_model") or config.get("model") or "")
        supports_images = bool(config.get("supports_images", True))
        source_label = "推理引擎" if source_kind == "reasoning" else "答题 API"
        reason = (
            ""
            if supports_images
            else f"当前已配通的{source_label}未声明支持看图；伴学助手仍支持文字提问，但无法直接审阅你的手写画布。"
        )
        return {
            "ok": True,
            "api_ready": True,
            "vision_ready": supports_images,
            "supports_images": supports_images,
            "source": source_kind,
            "source_label": source_label,
            "provider": provider,
            "provider_label": provider_label,
            "model": model,
            "reason": reason,
        }

    provider = str(fallback_meta.get("provider") or "")
    provider_label = provider_catalog.PROVIDER_NAMES.get(provider, provider)
    model = str(fallback_meta.get("model") or "")
    if fallback_meta.get("key_configured") and model:
        reason = f"推理引擎（{provider_label or provider} · {model}）尚未测试通过，请在「设置 → API 配置 → 推理引擎」点击「保存并测试」。"
    else:
        reason = "尚未配置并测通推理引擎（或答题 API），请在「设置 → API 配置 → 推理引擎」中填写密钥并测试通过。"
    return {
        "ok": True,
        "api_ready": False,
        "vision_ready": False,
        "supports_images": False,
        "source": "",
        "source_label": "",
        "provider": provider,
        "provider_label": provider_label,
        "model": model,
        "reason": reason,
    }


def companion_status_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    return JsonResponse(companion_status_payload())


def _shrink_snapshot_for_vlm(data_url: str) -> str:
    """Downscale whiteboard PNG to <=1600px on white background for crisp, cheap VLM reading."""
    img = decode_image_data_url(data_url)
    if img.mode in {"RGBA", "LA"} or "transparency" in img.info:
        bg = Image.new("RGB", img.size, (255, 255, 255))
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        img = bg
    else:
        img = img.convert("RGB")
    longest = max(img.width, img.height)
    if longest > MAX_VLM_SNAPSHOT_EDGE:
        ratio = MAX_VLM_SNAPSHOT_EDGE / float(longest)
        img = img.resize(
            (max(1, int(round(img.width * ratio))), max(1, int(round(img.height * ratio)))),
            Image.Resampling.LANCZOS,
        )
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _build_companion_prompt(
    *,
    question: dict[str, Any] | None,
    trigger: str,
    hint_level: int,
    user_message: str,
    telemetry: dict[str, Any],
    recent_tips: list[dict[str, Any]],
    has_image: bool,
) -> str:
    lines: list[str] = [
        "你是「题有据」内置白板右侧的【克制型数学伴学助手】。",
        "你的核心人格：安静、克制、苏格拉底式启发。你在旁边静静观察学生/学习者的手写解题进度，绝不抢戏、绝不啰嗦、绝不未经允许剧透完整答案。",
        "",
        "【严格遵守的克制规则】",
        "1. 当触发方式为自动巡检（auto_*）时：",
        "   - 如果画面空白或刚开始审题/抄条件，且未明显卡壳：设置 should_speak=false, urgency='silent', status='need_more_work'。",
        "   - 如果手写方向正确、步骤基本无误：设置 should_speak=false, urgency='silent', status='on_track'，headline 给一句 <=12 字的简短肯定（仅状态栏静默展示，不弹提醒卡片）。",
        "   - 只有当你确信看到【明确计算笔误/符号错误/漏条件/思路跑偏】或【明显卡壳停顿】时，才设 should_speak=true, urgency='gentle' 或 'nudge'。",
        "2. 无论自动还是手动，严禁重复 recent_tips 里已经提醒过的同一件事。",
        "3. 数学公式请使用标准 LaTeX（行内用 $...$，独立公式用 $$...$$）。",
        "4. 严格按提示等级控制信息量：",
        "   - Level 1（方向提示）：只点出切入思路、该盯住哪个条件或联想到哪个定理，绝对不能写出下一步具体式子或最终答案。",
        "   - Level 2（关键一步）：可点出关键辅助线、换元设法或下一步转化方向，但仍保留最终运算和结论给用户自己完成。",
        "   - Level 3（局部核对）：明确指出手写中哪一步有误或漏了什么条件，并解释为什么错，但不直接甩出整道题的完整解答。",
        "   - Level 4（完整思路对照）：清晰梳理完整解题脉络、关键步骤和核对要点。",
        "",
    ]

    if question:
        content = question.get("content") or {}
        lines.append("【当前题目】")
        if question.get("question_type_label"):
            lines.append(f"题型：{question['question_type_label']}")
        stem = str(content.get("stem") or "").strip()
        if stem:
            lines.append(f"题干：{stem}")
        options = content.get("options")
        if isinstance(options, dict) and options:
            opt_text = "\n".join(f"{k}. {v}" for k, v in options.items() if str(v or "").strip())
            if opt_text:
                lines.append(f"选项：\n{opt_text}")
        ref = question.get("reference_solution") or {}
        ref_ans = str(ref.get("answer") or "").strip()
        ref_ana = str(ref.get("analysis") or "").strip()
        if ref_ans or ref_ana:
            lines.append("")
            lines.append("【隐藏裁判参考（仅用于你内部判断对错，Level 1-3 绝对禁止照抄或剧透最终答案）】")
            if ref_ans:
                lines.append(f"参考答案：{ref_ans[:1500]}")
            if ref_ana:
                lines.append(f"参考解析：{ref_ana[:3000]}")
    else:
        lines.append("【当前场景】自由白板（未绑定题库具体题目），请直接根据白板手写内容与用户提问给予克制建议。")

    lines.append("")
    lines.append("【本次观察上下文】")
    lines.append(f"- 触发方式：{trigger}")
    lines.append(f"- 请求提示等级：Level {hint_level}（{HINT_LEVEL_LABELS.get(hint_level, '方向提示')}）")
    lines.append(f"- 是否附带当前白板截图：{'是（请仔细阅读图片中的手写步骤）' if has_image else '否（仅凭文字上下文判断）'}")
    lines.append(
        "- 本地书写节奏："
        f"总笔画约 {int(telemetry.get('stroke_count') or 0)} 笔，"
        f"本轮新增 {int(telemetry.get('stroke_delta') or 0)} 笔，"
        f"当前停顿 {int(telemetry.get('idle_seconds') or 0)} 秒，"
        f"近期擦除/撤销 {int(telemetry.get('recent_erases') or 0) + int(telemetry.get('recent_undos') or 0)} 次，"
        f"累计用时 {int(telemetry.get('elapsed_seconds') or 0)} 秒。"
    )
    if user_message:
        lines.append(f"- 用户主动提问：{user_message}")
    if recent_tips:
        lines.append("- 本题此前已给过的提示（请勿重复）：")
        for item in recent_tips[-4:]:
            hl = str(item.get("headline") or "").strip()
            sg = str(item.get("suggestion") or "").strip()
            if hl or sg:
                lines.append(f"  · [{hl}] {sg[:100]}")

    lines.append("")
    lines.append("【输出格式】只输出一个合法 JSON 对象，不要输出任何额外解释或前后缀：")
    lines.append(
        json.dumps(
            {
                "should_speak": True,
                "status": "on_track | minor_slip | stuck | completed | need_more_work",
                "urgency": "silent | gentle | nudge",
                "detected_stage": "审题中 / 列式中 / 化简推导 / 接近完成 / 已完成",
                "progress_percent": 35,
                "headline": "不超过18字的克制标题",
                "suggestion": "1到3句温和且符合当前提示等级的具体建议（可用 $...$ 公式）",
                "next_hint_level": 2,
            },
            ensure_ascii=False,
        )
    )
    return "\n".join(lines)


def _parse_companion_json(raw_text: str, *, hint_level: int, trigger: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    candidate = text
    fence = _JSON_FENCE_RE.search(text)
    if fence:
        candidate = fence.group(1)
    else:
        start, end = text.find("{"), text.rfind("}")
        if start != -1 and end > start:
            candidate = text[start : end + 1]
    parsed: dict[str, Any] | None = None
    try:
        obj = json.loads(candidate)
        if isinstance(obj, dict):
            parsed = obj
    except json.JSONDecodeError:
        parsed = None

    if parsed is None:
        fallback_text = text[:600] if text else "暂时未能读出清晰步骤，可以再多写一两步或直接问我。"
        is_auto = trigger in AUTO_TRIGGERS
        return {
            "should_speak": not is_auto,
            "status": "need_more_work" if is_auto else "stuck",
            "urgency": "silent" if is_auto else "gentle",
            "detected_stage": "思考中",
            "progress_percent": 0,
            "headline": "伴学提示" if not is_auto else "继续保持节奏",
            "suggestion": fallback_text,
            "next_hint_level": min(4, hint_level + 1),
        }

    status = str(parsed.get("status") or "on_track").strip()
    if status not in {"on_track", "minor_slip", "stuck", "completed", "need_more_work"}:
        status = "on_track"
    urgency = str(parsed.get("urgency") or "gentle").strip()
    if urgency not in {"silent", "gentle", "nudge"}:
        urgency = "gentle"
    should_speak = bool(parsed.get("should_speak", True))
    headline = str(parsed.get("headline") or "").strip()[:48]
    suggestion = str(parsed.get("suggestion") or "").strip()[:1600]
    detected_stage = str(parsed.get("detected_stage") or "").strip()[:24] or "推导中"
    try:
        progress_percent = max(0, min(100, int(parsed.get("progress_percent") or 0)))
    except (TypeError, ValueError):
        progress_percent = 0
    try:
        next_hint_level = max(1, min(4, int(parsed.get("next_hint_level") or min(4, hint_level + 1))))
    except (TypeError, ValueError):
        next_hint_level = min(4, hint_level + 1)

    if not headline:
        headline = {
            "on_track": "思路顺畅，继续推进",
            "minor_slip": "有一步值得再核对一下",
            "stuck": "需要一点方向提示吗",
            "completed": "推导看起来已接近收尾",
            "need_more_work": "慢慢来，先列出已知条件",
        }[status]

    return {
        "should_speak": should_speak,
        "status": status,
        "urgency": urgency,
        "detected_stage": detected_stage,
        "progress_percent": progress_percent,
        "headline": headline,
        "suggestion": suggestion,
        "next_hint_level": next_hint_level,
    }


def _apply_restraint_policy(
    result: dict[str, Any],
    *,
    trigger: str,
    recent_tips: list[dict[str, Any]],
) -> dict[str, Any]:
    """Code-level guarantee that auto-checks stay genuinely restrained and non-repetitive."""
    out = dict(result)
    if trigger in AUTO_TRIGGERS:
        if out["status"] in {"on_track", "need_more_work"} or not out["should_speak"] or out["urgency"] == "silent":
            out["should_speak"] = False
            out["urgency"] = "silent"
        elif out["headline"]:
            prev_headlines = {str(item.get("headline") or "").strip() for item in recent_tips[-3:]}
            if out["headline"] in prev_headlines:
                out["should_speak"] = False
                out["urgency"] = "silent"
    else:
        # User explicitly asked for help: always speak clearly.
        out["should_speak"] = True
        if out["urgency"] == "silent":
            out["urgency"] = "gentle"
    return out


def _invoke_companion_model(prompt: str, image_urls: list[str]) -> tuple[str, dict[str, Any]]:
    import time as _time

    config, _source_kind, _meta = _resolve_companion_config()
    if config is None:
        raise library_ai_settings.ServiceError(companion_status_payload()["reason"])

    request_config = dict(config)
    if request_config.get("model") in intake_agent_settings.NO_GENERIC_THINKING:
        request_config["thinking"] = False
    if image_urls and not request_config.get("supports_images"):
        image_urls = []

    # Reasoning/thinking models spend tokens on hidden CoT before writing JSON;
    # give thinking models ample headroom so they never truncate mid-thought.
    max_tokens = 8000 if request_config.get("thinking") else 2400

    total_attempts = len(library_ai_settings.RATE_LIMIT_BACKOFF) + 1
    with library_ai_settings._provider_gate(request_config):
        for attempt in range(total_attempts):
            try:
                return library_ai_settings._request(
                    request_config,
                    prompt,
                    image_urls,
                    max_tokens,
                    explicit_api=True,
                    standalone=True,
                )
            except library_ai_settings.RateLimitError as error:
                if attempt >= total_attempts - 1:
                    raise
                if library_ai_settings._has_ready_alternate_key(request_config):
                    continue
                delay = (
                    library_ai_settings.RATE_LIMIT_BACKOFF[attempt]
                    if error.retry_after is None
                    else min(15.0, error.retry_after)
                )
                if delay > 0:
                    _time.sleep(delay)
    raise AssertionError("unreachable")


@csrf_exempt
def companion_check_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """Evaluate whiteboard progress and return a restrained Socratic suggestion."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)

    try:
        payload = _json_body(request)
        trigger = str(payload.get("trigger") or "manual_check").strip()
        if trigger not in VALID_TRIGGERS:
            raise WhiteboardError("伴学触发类型不正确")
        try:
            hint_level = max(1, min(4, int(payload.get("hint_level") or 1)))
        except (TypeError, ValueError) as exc:
            raise WhiteboardError("提示等级必须是 1 到 4 的整数") from exc
        user_message = str(payload.get("user_message") or "").strip()[:MAX_USER_MESSAGE_CHARS]
        raw_telemetry = payload.get("telemetry")
        telemetry: dict[str, Any] = raw_telemetry if isinstance(raw_telemetry, dict) else {}
        snapshot_raw = str(payload.get("snapshot_data_url") or "").strip()

        stroke_delta = int(telemetry.get("stroke_delta") or 0)
        idle_seconds = int(telemetry.get("idle_seconds") or 0)
        recent_erases = int(telemetry.get("recent_erases") or 0) + int(telemetry.get("recent_undos") or 0)
        if trigger in AUTO_TRIGGERS and stroke_delta <= 0 and idle_seconds < 20 and recent_erases < 3:
            return JsonResponse(
                {
                    "ok": True,
                    "skipped": True,
                    "reason": "no_new_signal",
                    "result": {
                        "should_speak": False,
                        "status": "on_track",
                        "urgency": "silent",
                        "detected_stage": "书写中",
                        "progress_percent": 0,
                        "headline": "继续按你的节奏推进",
                        "suggestion": "",
                        "next_hint_level": hint_level,
                    },
                }
            )

        api_info = companion_status_payload()
        if not api_info["api_ready"]:
            return JsonResponse(
                {
                    "ok": False,
                    "api_ready": False,
                    "error": api_info["reason"],
                },
                status=503,
            )

        image_urls: list[str] = []
        if snapshot_raw and api_info["supports_images"]:
            image_urls.append(_shrink_snapshot_for_vlm(snapshot_raw))

        state = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
        recent_tips = list(state.get("tips") or [])
        question = _question_payload_for_whiteboard(board.publication)

        prompt = _build_companion_prompt(
            question=question,
            trigger=trigger,
            hint_level=hint_level,
            user_message=user_message,
            telemetry=telemetry,
            recent_tips=recent_tips,
            has_image=bool(image_urls),
        )
        raw_reply, meta = _invoke_companion_model(prompt, image_urls)
        parsed = _parse_companion_json(raw_reply, hint_level=hint_level, trigger=trigger)
        result = _apply_restraint_policy(parsed, trigger=trigger, recent_tips=recent_tips)

        now_iso = timezone.now().isoformat()
        state["last_checked_at"] = now_iso
        state["last_stage"] = result["detected_stage"]
        state["last_progress"] = result["progress_percent"]
        state["last_status"] = result["status"]
        if result["should_speak"] and result["suggestion"]:
            recent_tips.append(
                {
                    "id": uuid.uuid4().hex[:10],
                    "at": now_iso,
                    "trigger": trigger,
                    "hint_level": hint_level,
                    "status": result["status"],
                    "urgency": result["urgency"],
                    "headline": result["headline"],
                    "suggestion": result["suggestion"],
                    "user_message": user_message,
                }
            )
            state["tips"] = recent_tips[-MAX_COMPANION_TIPS:]
        board.companion_state = state
        board.save(update_fields=["companion_state", "updated_at"])

        return JsonResponse(
            {
                "ok": True,
                "skipped": False,
                "used_vision": bool(image_urls),
                "model": str(meta.get("model") or api_info["model"]),
                "result": result,
            }
        )
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except library_ai_settings.ServiceError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=503)
    except Exception as exc:  # noqa: BLE001 - 外部接口异常不应导致前端白屏
        logger.warning("whiteboard companion check failed: %s", exc)
        return JsonResponse({"ok": False, "error": f"伴学分析暂时未完成：{exc}"}, status=502)
