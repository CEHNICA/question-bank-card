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

from . import (
    intake_agent_settings,
    library,
    library_ai_settings,
    library_solutions,
    preferences,
    provider_catalog,
    qtypes,
)
from .models import PublishedQuestion, WhiteboardBoard

logger = logging.getLogger("core.whiteboard")

MAX_SVG_BYTES = 16 * 1024 * 1024
MAX_PREVIEW_BYTES = 12 * 1024 * 1024
MAX_PREVIEW_PIXELS = 24_000_000
MAX_VLM_SNAPSHOT_EDGE = 1600
MAX_AUTO_SNAPSHOT_EDGE = 1280
MAX_FAST_SNAPSHOT_EDGE = 960
MAX_PREV_SNAPSHOT_EDGE = 800
MAX_TITLE_CHARS = 200
MAX_USER_MESSAGE_CHARS = 600
MAX_COMPANION_TIPS = 12
MIN_CHECK_INTERVAL_SEC = 12
MAX_CHECK_INTERVAL_SEC = 180

VALID_PAPER_STYLES = frozenset(WhiteboardBoard.PaperStyle.values)
VALID_TRIGGERS = frozenset(
    {
        "auto_watch",
        "auto_pause",
        "auto_erase",
        "auto_milestone",
        "auto_blank",
        "gesture_question",
        "manual_check",
        "hint_step",
        "user_question",
    }
)
AUTO_TRIGGERS = frozenset({"auto_watch", "auto_pause", "auto_erase", "auto_milestone", "auto_blank"})
VALID_ACTIONS = frozenset({"stay_silent", "quiet_nod", "spot_pin", "soft_whisper", "celebrate_wrap"})
VALID_WAKE_EVENTS = frozenset({"erase_burst", "long_pause", "milestone", "stroke_stop"})
VALID_DUAL_MODES = frozenset({"dual", "fast_only", "deep_only"})
VALID_FAST_MODES = frozenset({"auto", "custom"})
VALID_BRAINS = frozenset({"fast", "deep"})
VALID_PERSONAS = frozenset({"lively", "gentle", "mentor", "minimal"})
PERSONA_ORDER = ("lively", "gentle", "mentor", "minimal")
PERSONA_SPECS: dict[str, dict[str, str]] = {
    "lively": {
        "key": "lively",
        "label": "活泼同桌",
        "tagline": "轻松有梗、爱打气，像靠谱又灵动的数学同桌",
        "voice_prompt": (
            "你的性格是【活泼同桌】：灵动、温暖、爱打趣但不油腻，说话像坐在旁边一起刷题的好朋友。"
            "语气自然亲切，可以适当带一点轻松的口语词（如「嘿」「诶」「哈」「别急」），绝不端老师架子，绝不说教。"
        ),
        "question_mark_example": "怎么啦，卡在这道题了吗？需要我帮忙给点方向吗？",
        "thinking_example": "诶这个题目有点复杂，我先仔细思考一下哈…",
    },
    "gentle": {
        "key": "gentle",
        "label": "温柔学姐",
        "tagline": "耐心细致、轻声鼓励，卡壳时陪你慢慢理顺",
        "voice_prompt": (
            "你的性格是【温柔学姐】：轻声细语、耐心包容、有共情力，说话像温柔又靠谱的学姐。"
            "先稳住对方心态，再顺着思路轻声引导，语气柔和真诚。"
        ),
        "question_mark_example": "怎么啦，是卡在这里了吗？需要我陪你一起理一下思路吗？",
        "thinking_example": "这道题稍微有点复杂，我先仔细思考一下，等我一小会儿呀…",
    },
    "mentor": {
        "key": "mentor",
        "label": "沉稳名师",
        "tagline": "条理清晰、直指要害，像经验丰富的数学老师",
        "voice_prompt": (
            "你的性格是【沉稳名师】：沉着清晰、点拨精准、言简意赅，像经验老道又平易近人的数学老师。"
            "少客套，说话稳重可靠，一句话直指关键。"
        ),
        "question_mark_example": "怎么了，卡在切入点了吗？需要我给一点提示吗？",
        "thinking_example": "这道题条件比较隐蔽，我先认真思考一下，稍等片刻。",
    },
    "minimal": {
        "key": "minimal",
        "label": "极简安静",
        "tagline": "惜字如金、绝不啰嗦，只给最精炼的一句话",
        "voice_prompt": (
            "你的性格是【极简安静】：克制、冷静、惜字如金，像安静专注的自习室同伴。"
            "没有任何多余铺垫或感叹词，尽量用最短的一句话表达清楚。"
        ),
        "question_mark_example": "卡住了？需要我给点方向吗？",
        "thinking_example": "这题有点复杂，我先想一下…",
    },
}

_VISION_ENGINE_TO_PROVIDER = {
    str(spec.get("engine") or ""): provider for provider, spec in provider_catalog.VISION.items()
}

FAST_MODEL_SUGGESTIONS: dict[str, list[str]] = {
    "minimax": ["MiniMax-M3", provider_catalog.MINIMAX_ANSWER_MODEL],
    "modelscope": ["Qwen/Qwen3.5-35B-A3B", "Qwen/Qwen3.5-27B"],
    "siliconflow": ["Qwen/Qwen3-VL-30B-A3B-Instruct", "Qwen/Qwen3-VL-32B-Instruct"],
    "gemini": ["gemini-2.5-flash-lite", "gemini-2.5-flash"],
    "zhipu": ["glm-4.6v-flash"],
    "opencode_go": ["minimax-m3", "qwen3.8-flash", "glm-5.3-flash", "gemini-4-argon", "deepseek-v4.1-flash"],
    "nvidia": ["nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", provider_catalog.NVIDIA_ANSWER_MODEL],
    "doubao": [str(provider_catalog.ANSWER_DEFAULTS["doubao"]["model"])],
    "deepseek": [str(provider_catalog.ANSWER_DEFAULTS["deepseek"]["model"])],
    "openrouter": [str(provider_catalog.ANSWER_DEFAULTS["openrouter"]["model"])],
}

_DATA_URL_PNG_RE = re.compile(r"^data:image/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
_SVG_SCRIPT_RE = re.compile(r"<script\b[^>]*>.*?</script>", re.IGNORECASE | re.DOTALL)
_SVG_HANDLER_RE = re.compile(r"""\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.IGNORECASE)
_SVG_JS_HREF_RE = re.compile(r"""((?:xlink:)?href\s*=\s*["'])\s*javascript:[^"']*""", re.IGNORECASE)
_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)
_INTERNAL_BRAIN_PREFIX_RE = re.compile(r"^(?:[⚡🧠]\s*)?(?:快脑|慢脑|推理脑|外脑)\s*[：:]\s*")

HINT_LEVEL_LABELS = {1: "方向提示（不剧透）", 2: "关键一步 / 辅助线", 3: "局部核对与纠错", 4: "完整思路对照"}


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
    if isinstance(visible_content.get("figures"), list):
        visible_content["figures"] = [
            fig
            for fig in visible_content["figures"]
            if not (isinstance(fig, dict) and str(fig.get("position") or "").strip().lower() == "answer")
        ]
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
        "has_reference_solution": bool(ref_solution["answer"] or ref_solution["analysis"] or ref_solution["figures"]),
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
            board = WhiteboardBoard.objects.create(publication=publication, title=title, paper_style=paper_style)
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
            if payload.get("mark_question_placed") is True:
                cstate = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
                if not cstate.get("question_placed"):
                    cstate["question_placed"] = True
                    board.companion_state = cstate
                    update_fields.append("companion_state")
            board.save(update_fields=list(dict.fromkeys(update_fields)))
            board_data = _board_summary_json(board)
            board_data["companion_state"] = board.companion_state if isinstance(board.companion_state, dict) else {}
            return JsonResponse({"ok": True, "board": board_data})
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


def _companion_settings_path() -> Path:
    return Path(settings.DATA_ROOT) / "whiteboard-companion-settings.json"


def load_companion_settings() -> dict[str, Any]:
    """Load non-secret whiteboard dual-brain & persona preferences from DATA_ROOT."""
    defaults = {"dual_mode": "dual", "fast_mode": "auto", "fast_provider": "", "fast_model": "", "persona": "lively"}
    path = _companion_settings_path()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return dict(defaults)
    if not isinstance(raw, dict):
        return dict(defaults)
    dual_mode = str(raw.get("dual_mode") or "dual").strip()
    if dual_mode not in VALID_DUAL_MODES:
        dual_mode = "dual"
    fast_mode = str(raw.get("fast_mode") or "auto").strip()
    if fast_mode not in VALID_FAST_MODES:
        fast_mode = "auto"
    fast_provider = str(raw.get("fast_provider") or "").strip()
    if fast_provider not in provider_catalog.ANSWER_DEFAULTS:
        fast_provider = ""
    fast_model = str(raw.get("fast_model") or "").strip()[:180]
    persona = str(raw.get("persona") or "lively").strip()
    if persona not in VALID_PERSONAS:
        persona = "lively"
    return {
        "dual_mode": dual_mode,
        "fast_mode": fast_mode if (fast_mode == "custom" and fast_provider and fast_model) else "auto",
        "fast_provider": fast_provider,
        "fast_model": fast_model,
        "persona": persona,
    }


def validate_companion_settings(
    payload: dict[str, Any], *, pending_cred_ops: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Validate and normalize companion settings without writing to disk."""
    if not isinstance(payload, dict):
        raise WhiteboardError("伴学配置格式不正确")
    current = load_companion_settings()
    dual_mode = str(payload.get("dual_mode") or current["dual_mode"]).strip()
    if dual_mode not in VALID_DUAL_MODES:
        raise WhiteboardError("双脑模式只能是 dual、fast_only 或 deep_only")
    fast_mode = str(payload.get("fast_mode") or current["fast_mode"]).strip()
    if fast_mode not in VALID_FAST_MODES:
        raise WhiteboardError("快脑配置模式只能是 auto 或 custom")
    persona = str(payload.get("persona") or current["persona"]).strip()
    if persona not in VALID_PERSONAS:
        raise WhiteboardError("伴学性格选项不受支持")
    fast_provider = str(
        payload.get("fast_provider") if "fast_provider" in payload else current["fast_provider"]
    ).strip()
    fast_model = str(payload.get("fast_model") if "fast_model" in payload else current["fast_model"]).strip()[:180]
    if fast_mode == "custom":
        if fast_provider not in provider_catalog.ANSWER_DEFAULTS:
            raise WhiteboardError("请选择有效的快脑服务商")
        if not fast_model or any(ord(ch) < 32 for ch in fast_model):
            raise WhiteboardError("请填写有效的快脑模型名称")
        key_status = library_ai_settings.saved_key_status().get(fast_provider, {})
        configured = key_status.get("configured") is True
        if isinstance(pending_cred_ops, dict) and fast_provider in pending_cred_ops:
            op = pending_cred_ops.get(fast_provider)
            if isinstance(op, dict):
                act = op.get("action")
                if act == "replace":
                    accounts = op.get("accounts")
                    configured = isinstance(accounts, list) and any(str(a or "").strip() for a in accounts)
                elif act == "clear":
                    configured = False
        if not configured:
            pname = provider_catalog.PROVIDER_NAMES.get(fast_provider, fast_provider)
            raise WhiteboardError(f"尚未在设置中保存 {pname} 密钥，请先前往「设置 → API 配置」填写密钥")
    else:
        fast_provider = ""
        fast_model = ""
    return {
        "dual_mode": dual_mode,
        "fast_mode": fast_mode,
        "fast_provider": fast_provider,
        "fast_model": fast_model,
        "persona": persona,
    }


def save_companion_settings(
    payload: dict[str, Any], *, pending_cred_ops: dict[str, Any] | None = None
) -> dict[str, Any]:
    next_cfg = validate_companion_settings(payload, pending_cred_ops=pending_cred_ops)
    _atomic_write(_companion_settings_path(), json.dumps(next_cfg, ensure_ascii=False, indent=2).encode("utf-8"))
    return next_cfg


def companion_settings_payload() -> dict[str, Any]:
    """Return full non-secret dual-brain & persona settings snapshot (zero decryption)."""
    prefs = load_companion_settings()
    key_states = library_ai_settings.saved_key_status()
    engines = []
    for prov in provider_catalog.ANSWER_ORDER:
        configured = key_states.get(prov, {}).get("configured") is True
        suggestions = list(FAST_MODEL_SUGGESTIONS.get(prov) or [])
        default_m = str(provider_catalog.ANSWER_DEFAULTS[prov]["model"])
        models = list(dict.fromkeys([*suggestions, default_m]))
        engines.append(
            {
                "provider": prov,
                "label": provider_catalog.PROVIDER_NAMES.get(prov, prov),
                "configured": configured,
                "models": models,
            }
        )
    engines.sort(key=lambda item: (not item["configured"], item["label"]))
    personas = [
        {"key": PERSONA_SPECS[k]["key"], "label": PERSONA_SPECS[k]["label"], "tagline": PERSONA_SPECS[k]["tagline"]}
        for k in PERSONA_ORDER
    ]
    return {"settings": prefs, "status": companion_status_payload(), "engines": engines, "personas": personas}


def _build_fast_request_config(
    provider: str, model: str, *, base_url: str = "", supports_images: bool | None = None
) -> dict[str, Any]:
    defaults = provider_catalog.ANSWER_DEFAULTS[provider]
    resolved_base = (base_url or str(defaults["base_url"])).rstrip("/")
    can_see = bool(defaults.get("supports_images", True)) if supports_images is None else bool(supports_images)
    if provider == "minimax" and model in library_ai_settings.MINIMAX_TEXT_MODELS:
        can_see = False
    is_forced_minimax_thinking = provider == "minimax" and model == library_ai_settings.MINIMAX_MODEL
    return {
        "provider": provider,
        "model": model,
        "base_url": resolved_base,
        "supports_images": can_see,
        "thinking": bool(is_forced_minimax_thinking),
        "reasoning_effort": "low",
    }


def _resolve_companion_config() -> tuple[dict[str, Any] | None, str, dict[str, Any]]:
    """Resolve the active Deep Brain (推理脑) for the Companion Learning Agent."""
    intake_cfg = intake_agent_settings.load()
    if intake_cfg.get("ready") is True:
        source_kind = "reasoning" if intake_cfg.get("source") == "agent" else "answer"
        return intake_cfg, source_kind, intake_cfg

    answer_status = library_ai_settings.public_status()
    if answer_status.get("api_ready") is True:
        return library_ai_settings._load(), "answer", answer_status

    return None, "", intake_cfg


def _resolve_fast_brain_config(deep_config: dict[str, Any] | None) -> tuple[dict[str, Any] | None, str]:
    """Resolve the active Fast Brain (快脑) with zero extra setup required.

    Priority:
      1. Explicit user custom Fast Brain choice (reusing saved provider keys).
      2. User's configured fast Vision Reading provider/model (e.g. MiniMax-M3 / glm-4.6v-flash /
         Qwen3.5-35B / gemini-2.5-flash) with thinking disabled, when its key is already saved.
      3. Same engine as Deep Brain running in fast low-latency mode (thinking=False or effort=low).
    """
    prefs = load_companion_settings()
    key_states = library_ai_settings.saved_key_status()

    if prefs["fast_mode"] == "custom" and prefs["fast_provider"] and prefs["fast_model"]:
        prov = prefs["fast_provider"]
        if key_states.get(prov, {}).get("configured") is True:
            return _build_fast_request_config(prov, prefs["fast_model"]), "自定义快脑"

    # Auto mode: prefer the user's configured Vision Reading model when it's a fast non-forced-thinking model
    try:
        model_prefs = preferences.load_configuration()
        primary_engine = str((model_prefs.get("roles") or {}).get("primary") or "")
        vision_provider = _VISION_ENGINE_TO_PROVIDER.get(primary_engine, "")
        if vision_provider and vision_provider in provider_catalog.ANSWER_DEFAULTS:
            if key_states.get(vision_provider, {}).get("configured") is True:
                vision_model = str(
                    (model_prefs.get("models") or {}).get(vision_provider)
                    or provider_catalog.VISION[vision_provider]["default_model"]
                ).strip()
                if vision_model and vision_model != library_ai_settings.MINIMAX_MODEL:
                    return _build_fast_request_config(vision_provider, vision_model), "自动快脑（看图模型极速档）"
    except Exception:  # noqa: BLE001
        pass

    if deep_config is not None:
        prov = str(deep_config.get("provider") or "")
        model = str(deep_config.get("resolved_model") or deep_config.get("model") or "")
        if prov in provider_catalog.ANSWER_DEFAULTS and model:
            return (
                _build_fast_request_config(
                    prov,
                    model,
                    base_url=str(deep_config.get("base_url") or ""),
                    supports_images=bool(deep_config.get("supports_images", True)),
                ),
                "自动快脑（同引擎极速档）",
            )
    return None, ""


def companion_status_payload() -> dict[str, Any]:
    """Read-only API readiness summary for the Dual-Brain Companion Learning Agent."""
    prefs = load_companion_settings()
    config, source_kind, fallback_meta = _resolve_companion_config()
    fast_cfg, fast_mode_label = _resolve_fast_brain_config(config)

    fast_brain = {
        "ready": fast_cfg is not None,
        "provider": str(fast_cfg.get("provider") or "") if fast_cfg else "",
        "provider_label": provider_catalog.PROVIDER_NAMES.get(str(fast_cfg.get("provider") or ""), "")
        if fast_cfg
        else "",
        "model": str(fast_cfg.get("model") or "") if fast_cfg else "",
        "supports_images": bool(fast_cfg.get("supports_images", True)) if fast_cfg else False,
        "mode_label": fast_mode_label,
    }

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
        persona_key = prefs["persona"]
        persona_spec = PERSONA_SPECS[persona_key]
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
            "dual_mode": prefs["dual_mode"],
            "fast_mode": prefs["fast_mode"],
            "persona": persona_key,
            "persona_label": persona_spec["label"],
            "fast_brain": fast_brain,
            "deep_brain": {
                "ready": True,
                "provider": provider,
                "provider_label": provider_label,
                "model": model,
                "source_label": source_label,
                "supports_images": supports_images,
            },
        }

    provider = str(fallback_meta.get("provider") or "")
    provider_label = provider_catalog.PROVIDER_NAMES.get(provider, provider)
    model = str(fallback_meta.get("model") or "")
    if fallback_meta.get("key_configured") and model:
        reason = f"推理引擎（{provider_label or provider} · {model}）尚未测试通过，请在「设置 → API 配置 → 推理与伴学」点击「保存并测试」。"
    else:
        reason = "尚未配置并测通推理引擎（或答题 API），请在「设置 → API 配置 → 推理与伴学」中填写密钥并测试通过。"
    persona_key = prefs["persona"]
    persona_spec = PERSONA_SPECS[persona_key]
    return {
        "ok": True,
        "api_ready": bool(fast_cfg is not None and prefs["dual_mode"] == "fast_only"),
        "vision_ready": bool(fast_brain["supports_images"] and prefs["dual_mode"] == "fast_only"),
        "supports_images": bool(fast_brain["supports_images"] and prefs["dual_mode"] == "fast_only"),
        "source": "",
        "source_label": "",
        "provider": provider,
        "provider_label": provider_label,
        "model": model,
        "reason": reason,
        "dual_mode": prefs["dual_mode"],
        "fast_mode": prefs["fast_mode"],
        "persona": persona_key,
        "persona_label": persona_spec["label"],
        "fast_brain": fast_brain,
        "deep_brain": {
            "ready": False,
            "provider": provider,
            "provider_label": provider_label,
            "model": model,
            "source_label": "",
            "supports_images": False,
        },
    }


def companion_status_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    return JsonResponse(companion_status_payload())


@csrf_exempt
def companion_settings_view(request: HttpRequest) -> HttpResponse:
    """GET/PUT whiteboard dual-brain & persona settings (no secrets stored or returned)."""
    if request.method == "GET":
        return JsonResponse({"ok": True, **companion_settings_payload()})

    if request.method in {"PUT", "POST"}:
        rejected = _guard(request)
        if rejected:
            return rejected
        try:
            payload = _json_body(request)
            saved = save_companion_settings(payload)
            return JsonResponse({"ok": True, "settings": saved, "status": companion_status_payload()})
        except WhiteboardError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)

    return HttpResponseNotAllowed(["GET", "PUT", "POST"])


def _shrink_snapshot_for_vlm(data_url: str, *, max_edge: int = MAX_VLM_SNAPSHOT_EDGE) -> str:
    """Downscale whiteboard PNG to <=max_edge on white background for crisp, cheap VLM reading."""
    img = decode_image_data_url(data_url)
    if img.mode in {"RGBA", "LA"} or "transparency" in img.info:
        bg = Image.new("RGB", img.size, (255, 255, 255))
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        img = bg
    else:
        img = img.convert("RGB")
    longest = max(img.width, img.height)
    limit = max(320, int(max_edge))
    if longest > limit:
        ratio = limit / float(longest)
        img = img.resize(
            (max(1, int(round(img.width * ratio))), max(1, int(round(img.height * ratio)))), Image.Resampling.LANCZOS
        )
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _clean_memory(raw: Any) -> dict[str, str]:
    if not isinstance(raw, dict):
        return {"student_approach": "", "holding_back": "", "mood": ""}
    return {
        "student_approach": str(raw.get("student_approach") or "").strip()[:120],
        "holding_back": str(raw.get("holding_back") or "").strip()[:120],
        "mood": str(raw.get("mood") or "").strip()[:80],
    }


def _clean_pin(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    try:
        x = float(raw.get("x"))  # type: ignore[arg-type]
        y = float(raw.get("y"))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    if not (0.0 <= x <= 1000.0 and 0.0 <= y <= 1000.0):
        return None
    note = str(raw.get("note") or "").strip()[:80]
    if not note:
        return None
    return {"x": round(max(24.0, min(976.0, x)), 1), "y": round(max(24.0, min(976.0, y)), 1), "note": note}


def _clean_gesture(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    kind = str(raw.get("kind") or "").strip()
    if kind not in {"question_mark"}:
        return None
    try:
        x = float(raw.get("x"))  # type: ignore[arg-type]
        y = float(raw.get("y"))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    if not (0.0 <= x <= 1000.0 and 0.0 <= y <= 1000.0):
        return None
    return {"kind": kind, "x": round(max(24.0, min(976.0, x)), 1), "y": round(max(24.0, min(976.0, y)), 1)}


def _build_fast_companion_prompt(
    *,
    question: dict[str, Any] | None,
    trigger: str,
    hint_level: int,
    user_message: str,
    telemetry: dict[str, Any],
    gesture: dict[str, Any] | None,
    has_image: bool,
    persona: str = "lively",
) -> str:
    """Internal first-response pass: speaks as ONE living companion with consistent persona."""
    spec = PERSONA_SPECS.get(persona) or PERSONA_SPECS["lively"]
    stroke_count = int(telemetry.get("stroke_count") or 0)
    sparse_canvas = stroke_count <= 5
    lines: list[str] = [
        "你是坐在学生手边的「题有据」数学伴学伙伴，对用户来说你就是唯一的一位真人同伴。",
        spec["voice_prompt"],
        "",
        "【核心人设与防出戏铁律（必须严格遵守）】",
        "1. 永远用第一人称「我」自然说话，严禁在任何回复里出现「快脑」「慢脑」「推理脑」「外脑」「系统」「AI」「大模型」「后端」等任何内部术语！",
        "2. 说话揉成【一句话】（最多两句，<=48 字），像真人张口就来的自然对话；绝不写标题、绝不分点、绝不甩一大段教科书。",
        "3. 数学符号用标准 LaTeX（行内 $...$），严禁剧透最终答案。",
        "4. 根据当前场景自主决定是否进入深度思考（need_deep）：",
        f"   - 【场景 A · 画了问号 `?` 且画布几乎还没动笔（当前笔画 {stroke_count} 笔）】："
        f"此时别急着一口气甩解题步骤！像真人同桌看到你画了个问号那样自然搭话，例如：「{spec['question_mark_example']}」，"
        "设 need_deep=false，等对方开口或点按钮再展开！",
        "   - 【场景 B · 顺畅书写中的自动巡检（auto_* 触发且没明显卡壳报错）】：选 stay_silent 或 quiet_nod，设 need_deep=false，不打扰。",
        "   - 【场景 C · 轻松聊天/吐槽/打招呼（如「好难」「累了」「谢谢」「哈哈」）】：按你的性格自然接一句，设 need_deep=false。",
        f"   - 【场景 D · 复杂题目或需要严谨推演/验算（如学生点了给方向/关键步/查验算、提了具体数学问题、或在已有手写步骤旁画了 `?`）】：不要硬猜乱算！用你自己的第一人称自然说一句正在动脑（例如：「{spec['thinking_example']}」或「让我仔细看下你这步，思考一会儿马上回你…」），然后设 need_deep=true，并在内部字段 deep_focus 写下要重点推演的方向（deep_focus 不会展示给用户）。",
        "",
    ]
    if question:
        content = question.get("content") or {}
        stem = str(content.get("stem") or "").strip()
        if stem:
            lines.append(f"【题目】{stem[:500]}")
        options = content.get("options")
        if isinstance(options, dict) and options:
            opt_text = " / ".join(f"{k}. {v}" for k, v in options.items() if str(v or "").strip())
            if opt_text:
                lines.append(f"【选项】{opt_text[:300]}")
    else:
        lines.append("【当前场景】自由白板（无绑定题干）。")

    lines.append("")
    lines.append("【现场动态】")
    lines.append(f"- 触发方式：{trigger}（请求等级 Level {hint_level}）")
    if gesture and gesture.get("kind") == "question_mark":
        if sparse_canvas:
            lines.append(
                f"- 学生刚在画布 ({gesture['x']}, {gesture['y']}) 画了个问号 `?`，目前几乎还没写出解题步骤（总笔画仅 {stroke_count} 笔）。"
                "请优先按【场景 A】像真人一样关切地问一句「怎么了 / 需要我帮忙吗」，设 need_deep=false！"
            )
        else:
            lines.append(
                f"- 学生刚在画布 ({gesture['x']}, {gesture['y']}) 处画了个问号 `?`，且画布上已有 {stroke_count} 笔手写过程。"
                "如果一眼看穿小失误可直接温柔提醒（need_deep=false）；若需仔细推演则说一句「我先思考一下」并设 need_deep=true。"
            )
    if user_message:
        lines.append(f"- 学生刚刚对你说：{user_message}")
    lines.append(
        f"- 画面与节律：{'附当前画布截图' if has_image else '无图'}；"
        f"总笔画 {stroke_count} 笔，停顿 {int(telemetry.get('idle_seconds') or 0)} 秒，"
        f"近期擦改 {int(telemetry.get('recent_erases') or 0) + int(telemetry.get('recent_undos') or 0)} 次。"
    )
    lines.append("")
    lines.append("【输出格式】只输出一个合法 JSON 对象，不要任何多余前后缀：")
    lines.append(
        json.dumps(
            {
                "action": "stay_silent | quiet_nod | soft_whisper | spot_pin | celebrate_wrap",
                "should_speak": True,
                "status": "on_track | minor_slip | stuck | completed | need_more_work",
                "urgency": "silent | gentle | nudge",
                "detected_stage": "审题中 / 列式中 / 推导中 / 接近完成",
                "progress_percent": 20,
                "headline": "内部短摘要（<=10字）",
                "suggestion": "揉成一句自然像真人说的话（<=48字，严格符合当前性格，绝不提快脑/推理脑/系统）",
                "need_deep": False,
                "deep_focus": "内部思考备忘（不展示给学生，need_deep为false时留空）",
                "next_check_in_seconds": 45,
                "wake_on": ["erase_burst", "long_pause", "milestone"],
                "next_hint_level": min(4, hint_level + 1),
            },
            ensure_ascii=False,
        )
    )
    return "\n".join(lines)


def _build_companion_prompt(
    *,
    question: dict[str, Any] | None,
    trigger: str,
    hint_level: int,
    user_message: str,
    telemetry: dict[str, Any],
    recent_tips: list[dict[str, Any]],
    working_memory: dict[str, str] | None = None,
    gesture: dict[str, Any] | None = None,
    fast_reply: str = "",
    has_image: bool,
    has_previous_image: bool = False,
    persona: str = "lively",
) -> str:
    spec = PERSONA_SPECS.get(persona) or PERSONA_SPECS["lively"]
    lines: list[str] = [
        "你是坐在学生右手边的「题有据」数学伴学伙伴，对用户来说你就是唯一的一位真人同伴。",
        spec["voice_prompt"],
        "",
        "【自然对话与防出戏铁律（必须严格遵守）】",
        "1. 永远以第一人称「我」开口说话，严禁在任何回复中提及「快脑」「慢脑」「推理脑」「外脑」「系统」「AI」「大模型」等字眼！",
        "2. 把核心点拨揉成【一段连贯自然的话】（优先 1~2 句、简明有力，除非 Level 4 完整对照否则绝不写长篇教科书或编号条目）。",
        "3. 数学公式用标准 LaTeX（行内 $...$，独立 $$...$$）；严禁重复 recent_tips 里已提醒过的同一件事。",
        "",
        "【五档渐进式表达（由你自主选择最合适的一档 action）】",
        "1. stay_silent：完全静默（不改变界面）。适用于：刚审题/抄条件、正在顺畅书写、或信息太少看不出问题。",
        "2. quiet_nod：安静点头（绿点温柔呼吸一下，状态栏轻显 <=10 字正向确认，如「配方法很稳」，绝不弹消息气泡）。适用于：学生刚漂亮地迈过一个关键步。",
        "3. spot_pin：画布空间小锚点（直接在出错步骤或学生手画的 `?`/圈画处旁边亮起一枚极小的可悬停圆点）。适用于：看清了某一处具体笔误/移项漏变号/漏定义域，或学生用 `?` / 画圈指点某一处。使用 spot_pin 时必须给出 pin: {x, y, note}（坐标 0~1000 归一化，note <=45 字）。",
        "4. soft_whisper：右侧伴学消息气泡。适用于：卡壳停顿、思路跑偏、反复擦改，或学生主动求助。",
        "5. celebrate_wrap：完题收尾（简短真诚夸一句，提醒可存为解析图或做下一题）。适用于：学生已写出清晰推导并得出正确结论。",
        "",
        "【自主排程（由你决定下次何时再看）】",
        "- next_check_in_seconds（12~180）：顺畅推导给 60~120 秒；走到易错关口给 15~25 秒并带上 stroke_stop；刚给完提示给 40~60 秒；已完成或长思考给 120~180 秒。",
        '- wake_on：从 ["erase_burst", "long_pause", "milestone", "stroke_stop"] 中选择。',
        "",
        "【教学克制原则】",
        "1. 顺着学生自己的解法流派走（见下方心智笔记），只要可行绝不强塞参考答案的另一套做法。",
        "2. 自动巡检（auto_*）时：思路正确只能选 stay_silent 或 quiet_nod；确有笔误、漏条件、卡壳或完题才开口。",
        "3. 严格按提示等级控制信息量：",
        "   - Level 1（方向提示）：用一两句点出切入思路或该盯住的条件，绝不写出下一步具体式子或最终答案。",
        "   - Level 2（关键一步）：点出关键辅助线、换元设法或下一步转化方向，保留最终运算给对方完成。",
        "   - Level 3（局部核对）：明确指出手写中哪一步有误或漏了什么条件及原因，不甩整道题完整解答。",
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
            lines.append("【隐藏裁判参考（仅用于你内部核对对错，Level 1-3 绝对禁止照抄或剧透最终答案）】")
            if ref_ans:
                lines.append(f"参考答案：{ref_ans[:1500]}")
            if ref_ana:
                lines.append(f"参考解析：{ref_ana[:3000]}")
    else:
        lines.append("【当前场景】自由白板（未绑定题库具体题目），请直接根据白板手写内容与用户提问给予自主伴学建议。")

    mem = _clean_memory(working_memory)
    if any(mem.values()):
        lines.append("")
        lines.append("【你上一次留给自己的内部心智笔记（学生不可见）】")
        if mem["student_approach"]:
            lines.append(f"- 学生当前解法流派：{mem['student_approach']}")
        if mem["holding_back"]:
            lines.append(f"- 你此前按住暂未说破的观察点：{mem['holding_back']}")
        if mem["mood"]:
            lines.append(f"- 节奏与状态判断：{mem['mood']}")

    lines.append("")
    lines.append("【本次观察上下文】")
    lines.append(f"- 触发方式：{trigger}")
    lines.append(f"- 请求提示等级：Level {hint_level}（{HINT_LEVEL_LABELS.get(hint_level, '方向提示')}）")
    if has_image and has_previous_image:
        lines.append(
            "- 附带图片：共 2 张。第 1 张是【上次观察时的白板】，第 2 张是【当前最新白板】；请重点对比前后变化，spot_pin 的 (x, y) 坐标必须基于第 2 张最新画面（0~1000 归一化）。"
        )
    elif has_image:
        lines.append(
            "- 附带图片：1 张【当前最新白板】；请仔细阅读手写步骤，spot_pin 的 (x, y) 坐标基于这张画面（0~1000 归一化，左上角 0,0，右下角 1000,1000）。"
        )
    else:
        lines.append("- 附带图片：无（仅凭文字上下文判断）")
    lines.append(
        "- 本地书写节奏："
        f"总笔画约 {int(telemetry.get('stroke_count') or 0)} 笔，"
        f"本轮新增 {int(telemetry.get('stroke_delta') or 0)} 笔，"
        f"当前停顿 {int(telemetry.get('idle_seconds') or 0)} 秒，"
        f"近期擦除/撤销 {int(telemetry.get('recent_erases') or 0) + int(telemetry.get('recent_undos') or 0)} 次，"
        f"累计用时 {int(telemetry.get('elapsed_seconds') or 0)} 秒。"
    )
    if gesture and gesture.get("kind") == "question_mark":
        lines.append(
            f"- 学生手势召唤：刚刚在画布归一化坐标 ({gesture['x']}, {gesture['y']}) 处画了一个问号 `?`。"
            "请重点看该坐标附近的题干、图形或手写步骤，优先使用 spot_pin 将锚点贴在附近，并用一句话温柔点拨。"
        )
    if fast_reply:
        lines.append(
            f"- 你刚刚已经对学生说了一句过渡话（「{fast_reply[:120]}」）表示正在思考。"
            "现在你已经想清楚了：请直接用完全一致的性格和语气，给出揉成一两句的最终回复（界面会直接把过渡话更新成你这句最终回复，所以要自然完整、别重复「我想好了」之类的多余套话）。"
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
                "action": "stay_silent | quiet_nod | spot_pin | soft_whisper | celebrate_wrap",
                "should_speak": True,
                "status": "on_track | minor_slip | stuck | completed | need_more_work",
                "urgency": "silent | gentle | nudge",
                "detected_stage": "审题中 / 列式中 / 化简推导 / 接近完成 / 已完成",
                "progress_percent": 35,
                "headline": "不超过12字的内部短摘要（quiet_nod时显示）",
                "suggestion": "揉成1~2句自然像真人同桌说的话（符合当前性格与提示等级，绝不出现快脑/推理脑等词；stay_silent/quiet_nod可留空）",
                "pin": {"x": 460, "y": 320, "note": "仅 spot_pin 时填写，不超过45字"},
                "next_check_in_seconds": 45,
                "wake_on": ["erase_burst", "long_pause", "milestone"],
                "memory": {
                    "student_approach": "一句话记下学生正在走的解法流派",
                    "holding_back": "记下你观察到但暂时忍住不剧透的暗坑",
                    "mood": "流畅 / 谨慎试探 / 略显卡壳",
                },
                "next_hint_level": 2,
            },
            ensure_ascii=False,
        )
    )
    return "\n".join(lines)


def _default_next_check_seconds(action: str, status: str) -> int:
    if action == "celebrate_wrap" or status == "completed":
        return 150
    if action == "spot_pin" or status == "minor_slip":
        return 25
    if action == "soft_whisper" or status == "stuck":
        return 45
    if action == "quiet_nod" or status == "on_track":
        return 60
    return 45


def _parse_companion_json(
    raw_text: str, *, hint_level: int, trigger: str, brain: str = "deep", gesture: dict[str, Any] | None = None
) -> dict[str, Any]:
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
            "action": "stay_silent" if is_auto else "soft_whisper",
            "should_speak": not is_auto,
            "status": "need_more_work" if is_auto else "stuck",
            "urgency": "silent" if is_auto else "gentle",
            "detected_stage": "思考中",
            "progress_percent": 0,
            "headline": "伴学提示" if not is_auto else "继续保持节奏",
            "suggestion": fallback_text if not is_auto else "",
            "pin": None,
            "need_deep": brain == "fast" and not is_auto,
            "deep_focus": "",
            "next_check_in_seconds": 60 if is_auto else 45,
            "wake_on": ["erase_burst", "long_pause", "milestone"],
            "memory": {"student_approach": "", "holding_back": "", "mood": ""},
            "next_hint_level": min(4, hint_level + 1),
        }

    status = str(parsed.get("status") or "on_track").strip()
    if status not in {"on_track", "minor_slip", "stuck", "completed", "need_more_work"}:
        status = "on_track"
    urgency = str(parsed.get("urgency") or "gentle").strip()
    if urgency not in {"silent", "gentle", "nudge"}:
        urgency = "gentle"
    should_speak = bool(parsed.get("should_speak", True))
    headline = _INTERNAL_BRAIN_PREFIX_RE.sub("", str(parsed.get("headline") or "").strip())[:48]
    suggestion = _INTERNAL_BRAIN_PREFIX_RE.sub("", str(parsed.get("suggestion") or "").strip())[:1600]
    detected_stage = str(parsed.get("detected_stage") or "").strip()[:24] or "推导中"
    pin = _clean_pin(parsed.get("pin"))
    memory = _clean_memory(parsed.get("memory"))
    raw_need_deep = parsed.get("need_deep")
    if isinstance(raw_need_deep, bool):
        need_deep = raw_need_deep
    else:
        need_deep = brain == "fast" and (
            trigger in {"gesture_question", "hint_step"} or status in {"minor_slip", "stuck"}
        )
    deep_focus = str(parsed.get("deep_focus") or "").strip()[:80]

    raw_action = str(parsed.get("action") or "").strip()
    if raw_action in VALID_ACTIONS:
        action = raw_action
    elif not should_speak or urgency == "silent":
        action = "quiet_nod" if (status == "on_track" and headline) else "stay_silent"
    elif status == "completed":
        action = "celebrate_wrap"
    elif pin is not None:
        action = "spot_pin"
    else:
        action = "soft_whisper"

    if action != "spot_pin":
        if action in {"stay_silent", "quiet_nod", "celebrate_wrap"}:
            pin = None

    if trigger == "gesture_question" and gesture and pin is None and brain == "deep":
        pin_note = (suggestion or headline or "从这里入手再核对一下").split("\n")[0][:48]
        if pin_note:
            pin = {"x": gesture["x"], "y": gesture["y"], "note": pin_note}
            if action in {"stay_silent", "quiet_nod", "soft_whisper"}:
                action = "spot_pin"

    try:
        progress_percent = max(0, min(100, int(parsed.get("progress_percent") or 0)))
    except (TypeError, ValueError):
        progress_percent = 0
    try:
        raw_next_hint = int(parsed.get("next_hint_level") or min(4, hint_level + 1))
    except (TypeError, ValueError):
        raw_next_hint = min(4, hint_level + 1)
    min_next_hint = min(4, hint_level + 1) if hint_level < 4 else 4
    next_hint_level = max(min_next_hint, min(4, raw_next_hint))

    raw_next = parsed.get("next_check_in_seconds")
    try:
        next_check = int(raw_next) if raw_next is not None else _default_next_check_seconds(action, status)
    except (TypeError, ValueError):
        next_check = _default_next_check_seconds(action, status)
    next_check = max(MIN_CHECK_INTERVAL_SEC, min(MAX_CHECK_INTERVAL_SEC, next_check))

    raw_wake = parsed.get("wake_on")
    if isinstance(raw_wake, list):
        wake_on = [str(item) for item in raw_wake if str(item) in VALID_WAKE_EVENTS]
    else:
        wake_on = ["erase_burst", "long_pause", "milestone"]

    if not headline:
        headline = {
            "on_track": "思路很稳",
            "minor_slip": "有一步值得再核对一下",
            "stuck": "需要一点方向提示吗",
            "completed": "推导已完整收尾",
            "need_more_work": "慢慢来，先列出已知条件",
        }[status]

    return {
        "action": action,
        "should_speak": should_speak,
        "status": status,
        "urgency": urgency,
        "detected_stage": detected_stage,
        "progress_percent": progress_percent,
        "headline": headline,
        "suggestion": suggestion,
        "pin": pin,
        "need_deep": bool(need_deep) if brain == "fast" else False,
        "deep_focus": deep_focus if brain == "fast" else "",
        "next_check_in_seconds": next_check,
        "wake_on": wake_on,
        "memory": memory,
        "next_hint_level": next_hint_level,
    }


def _apply_restraint_policy(
    result: dict[str, Any], *, trigger: str, recent_tips: list[dict[str, Any]]
) -> dict[str, Any]:
    """Code-level guarantee that auto-checks stay genuinely restrained and non-repetitive."""
    out = dict(result)
    action = str(out.get("action") or "soft_whisper")
    if trigger in AUTO_TRIGGERS:
        if action == "spot_pin" and not out.get("pin"):
            action = "soft_whisper"
        if out["status"] == "on_track" and action not in {"stay_silent", "quiet_nod"}:
            action = "quiet_nod" if out.get("headline") else "stay_silent"
        elif (out["status"] == "need_more_work" and action != "spot_pin") or (
            (not out["should_speak"] or out["urgency"] == "silent") and action not in {"stay_silent", "quiet_nod"}
        ):
            action = "stay_silent"

        if action in {"stay_silent", "quiet_nod"}:
            out["action"] = action
            out["should_speak"] = False
            out["urgency"] = "silent"
            out["pin"] = None
            if action == "quiet_nod":
                out["headline"] = str(out.get("headline") or "思路很稳")[:12]
        else:
            out["action"] = action
            out["should_speak"] = True
            if out["urgency"] == "silent":
                out["urgency"] = "gentle"
            prev_headlines = {str(item.get("headline") or "").strip() for item in recent_tips[-3:]}
            prev_pins = {
                str((item.get("pin") or {}).get("note") or "").strip()
                for item in recent_tips[-3:]
                if isinstance(item.get("pin"), dict)
            }
            pin_note = str((out.get("pin") or {}).get("note") or "").strip()
            if (out["headline"] and out["headline"] in prev_headlines) or (pin_note and pin_note in prev_pins):
                out["action"] = "stay_silent"
                out["should_speak"] = False
                out["urgency"] = "silent"
                out["pin"] = None
    else:
        # User explicitly asked for help: always respond clearly.
        out["should_speak"] = True
        if action in {"stay_silent", "quiet_nod"}:
            out["action"] = "celebrate_wrap" if out["status"] == "completed" else "soft_whisper"
        elif action == "spot_pin" and not out.get("pin"):
            out["action"] = "soft_whisper"
        if out["urgency"] == "silent":
            out["urgency"] = "gentle"
    return out


def _invoke_companion_model(prompt: str, image_urls: list[str], *, brain: str = "deep") -> tuple[str, dict[str, Any]]:
    import time as _time

    deep_config, _source_kind, _meta = _resolve_companion_config()
    if brain == "fast":
        fast_config, _mode_label = _resolve_fast_brain_config(deep_config)
        config = fast_config or deep_config
    else:
        config = deep_config

    if config is None:
        raise library_ai_settings.ServiceError(companion_status_payload()["reason"])

    request_config = dict(config)
    if request_config.get("model") in intake_agent_settings.NO_GENERIC_THINKING:
        request_config["thinking"] = False
    if image_urls and not request_config.get("supports_images"):
        image_urls = []

    if brain == "fast":
        # Fast Brain aims for ~1-3s conversational speed; only keep light headroom if forced-thinking model
        max_tokens = 1200 if request_config.get("thinking") else 640
    else:
        # Deep Brain gets ample CoT headroom so rigorous math verification never truncates
        max_tokens = 8000 if request_config.get("thinking") else 2400

    total_attempts = len(library_ai_settings.RATE_LIMIT_BACKOFF) + 1
    with library_ai_settings._provider_gate(request_config):
        for attempt in range(total_attempts):
            try:
                return library_ai_settings._request(
                    request_config, prompt, image_urls, max_tokens, explicit_api=True, standalone=True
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
    """Evaluate whiteboard progress using Fast Brain (System 1) or Deep Brain (System 2)."""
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
        raw_brain = str(payload.get("brain") or "deep").strip().lower()
        brain = raw_brain if raw_brain in VALID_BRAINS else "deep"
        user_message = str(payload.get("user_message") or "").strip()[:MAX_USER_MESSAGE_CHARS]
        fast_reply = str(payload.get("fast_reply") or "").strip()[:240]
        gesture = _clean_gesture(payload.get("gesture"))
        raw_telemetry = payload.get("telemetry")
        telemetry: dict[str, Any] = raw_telemetry if isinstance(raw_telemetry, dict) else {}
        snapshot_raw = str(payload.get("snapshot_data_url") or "").strip()
        prev_snapshot_raw = str(payload.get("previous_snapshot_data_url") or "").strip()

        stroke_delta = int(telemetry.get("stroke_delta") or 0)
        idle_seconds = int(telemetry.get("idle_seconds") or 0)
        recent_erases = int(telemetry.get("recent_erases") or 0) + int(telemetry.get("recent_undos") or 0)
        if trigger in AUTO_TRIGGERS and stroke_delta <= 0 and idle_seconds < 20 and recent_erases < 3:
            return JsonResponse(
                {
                    "ok": True,
                    "skipped": True,
                    "reason": "no_new_signal",
                    "brain": brain,
                    "brain_label": "快脑" if brain == "fast" else "推理脑",
                    "result": {
                        "action": "stay_silent",
                        "should_speak": False,
                        "status": "on_track",
                        "urgency": "silent",
                        "detected_stage": "书写中",
                        "progress_percent": 0,
                        "headline": "继续按你的节奏推进",
                        "suggestion": "",
                        "pin": None,
                        "need_deep": False,
                        "deep_focus": "",
                        "next_check_in_seconds": 45,
                        "wake_on": ["erase_burst", "long_pause", "milestone"],
                        "next_hint_level": hint_level,
                    },
                }
            )

        api_info = companion_status_payload()
        fast_info = api_info.get("fast_brain") or {}
        deep_info = api_info.get("deep_brain") or {}
        selected_ready = bool(fast_info.get("ready")) if brain == "fast" else bool(api_info.get("api_ready"))
        if not selected_ready and not api_info["api_ready"]:
            return JsonResponse({"ok": False, "api_ready": False, "error": api_info["reason"]}, status=503)

        can_send_images = (
            bool(fast_info.get("supports_images", api_info["supports_images"]))
            if brain == "fast"
            else bool(deep_info.get("supports_images", api_info["supports_images"]))
        )
        image_urls: list[str] = []
        has_previous_image = False
        if snapshot_raw and can_send_images:
            if brain == "fast":
                curr_edge = MAX_FAST_SNAPSHOT_EDGE
            elif trigger in AUTO_TRIGGERS:
                curr_edge = MAX_AUTO_SNAPSHOT_EDGE
            else:
                curr_edge = MAX_VLM_SNAPSHOT_EDGE
            curr_img = _shrink_snapshot_for_vlm(snapshot_raw, max_edge=curr_edge)
            if brain == "deep" and prev_snapshot_raw and prev_snapshot_raw != snapshot_raw:
                try:
                    prev_img = _shrink_snapshot_for_vlm(prev_snapshot_raw, max_edge=MAX_PREV_SNAPSHOT_EDGE)
                    if prev_img != curr_img:
                        image_urls.append(prev_img)
                        has_previous_image = True
                except WhiteboardError:
                    pass
            image_urls.append(curr_img)

        state = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
        recent_tips = list(state.get("tips") or [])
        prior_memory = _clean_memory(state.get("memory"))
        question = _question_payload_for_whiteboard(board.publication)
        persona = str(api_info.get("persona") or load_companion_settings().get("persona") or "lively")
        if persona not in VALID_PERSONAS:
            persona = "lively"

        if brain == "fast":
            prompt = _build_fast_companion_prompt(
                question=question,
                trigger=trigger,
                hint_level=hint_level,
                user_message=user_message,
                telemetry=telemetry,
                gesture=gesture,
                has_image=bool(image_urls),
                persona=persona,
            )
            raw_reply, meta = _invoke_companion_model(prompt, image_urls, brain="fast")
        else:
            prompt = _build_companion_prompt(
                question=question,
                trigger=trigger,
                hint_level=hint_level,
                user_message=user_message,
                telemetry=telemetry,
                recent_tips=recent_tips,
                working_memory=prior_memory,
                gesture=gesture,
                fast_reply=fast_reply,
                has_image=bool(image_urls),
                has_previous_image=has_previous_image,
                persona=persona,
            )
            raw_reply, meta = _invoke_companion_model(prompt, image_urls)

        parsed = _parse_companion_json(raw_reply, hint_level=hint_level, trigger=trigger, brain=brain, gesture=gesture)
        result = _apply_restraint_policy(parsed, trigger=trigger, recent_tips=recent_tips)

        # In auto checks, if Fast Brain decided to stay silent or quiet_nod, don't wake Deep Brain
        if brain == "fast" and trigger in AUTO_TRIGGERS and result["action"] in {"stay_silent", "quiet_nod"}:
            result["need_deep"] = False
        # Only suggest deep handoff if Deep Brain is actually ready & configured in dual mode
        if brain == "fast" and not deep_info.get("ready"):
            result["need_deep"] = False

        now_iso = timezone.now().isoformat()
        state["last_checked_at"] = now_iso
        state["last_stage"] = result["detected_stage"]
        if result["progress_percent"] > 0:
            state["last_progress"] = result["progress_percent"]
        state["last_status"] = result["status"]
        state["last_action"] = result["action"]
        if brain == "deep":
            next_memory = _clean_memory(result.get("memory"))
            if any(next_memory.values()):
                state["memory"] = {
                    key: next_memory[key] or prior_memory.get(key, "")
                    for key in ("student_approach", "holding_back", "mood")
                }
        # Only persist final tips (Deep Brain replies or standalone Fast Brain replies that don't hand off)
        if (
            result["should_speak"]
            and (result["suggestion"] or result.get("pin"))
            and (brain == "deep" or not result.get("need_deep"))
        ):
            recent_tips.append(
                {
                    "id": uuid.uuid4().hex[:10],
                    "at": now_iso,
                    "trigger": trigger,
                    "brain": brain,
                    "action": result["action"],
                    "hint_level": hint_level,
                    "status": result["status"],
                    "urgency": result["urgency"],
                    "headline": result["headline"],
                    "suggestion": result["suggestion"],
                    "pin": result.get("pin"),
                    "user_message": user_message,
                }
            )
            state["tips"] = recent_tips[-MAX_COMPANION_TIPS:]
        board.companion_state = state
        board.save(update_fields=["companion_state", "updated_at"])

        public_result = {k: v for k, v in result.items() if k != "memory"}
        fallback_model = str(fast_info.get("model") or api_info["model"]) if brain == "fast" else str(api_info["model"])
        return JsonResponse(
            {
                "ok": True,
                "skipped": False,
                "brain": brain,
                "brain_label": "快脑" if brain == "fast" else "推理脑",
                "used_vision": bool(image_urls),
                "used_diff": has_previous_image,
                "model": str(meta.get("model") or fallback_model),
                "result": public_result,
            }
        )
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except library_ai_settings.ServiceError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=503)
    except Exception as exc:  # noqa: BLE001 - 外部接口异常不应导致前端白屏
        logger.warning("whiteboard companion check failed: %s", exc)
        return JsonResponse({"ok": False, "error": f"伴学分析暂时未完成：{exc}"}, status=502)
