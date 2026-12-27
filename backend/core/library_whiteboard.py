"""Built-in offline whiteboard canvas storage & open Sidecar proxy for Companion AI.

Each ``WhiteboardBoard`` persists its vector SVG and optional PNG preview under
``<DATA_ROOT>/whiteboards/<board_id>/`` and stores public companion history in
``WhiteboardBoard.companion_state``.

All proprietary Companion AI intelligence (dual-brain prompts, emotion homeostasis,
cross-board memory/autoDream, expression/sticker engine, and client telemetry scripts)
runs in an isolated external Sidecar process via ``companion_client``. When the
Sidecar is not installed, whiteboard drawing, question display, and saving solution
figures continue to work seamlessly.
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
import urllib.parse
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

from django.conf import settings
from django.http import HttpRequest, HttpResponse, HttpResponseNotAllowed, JsonResponse, StreamingHttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from PIL import Image, ImageOps, UnidentifiedImageError

from . import companion_client, lan_access, library, library_ai_settings, library_solutions, qtypes, sqlite_safety
from .models import PublishedQuestion, WhiteboardBoard

logger = logging.getLogger("core.whiteboard")

MAX_SVG_BYTES = 16 * 1024 * 1024
MAX_PREVIEW_BYTES = 12 * 1024 * 1024
MAX_PREVIEW_PIXELS = 24_000_000
MAX_UPLOAD_BYTES = 4 * 1024 * 1024
MAX_TITLE_CHARS = 200
MAX_PRETHINK_IMAGES = 2
# 发给伴学 Sidecar 的题图：等比缩到可读尺寸，再压到 1.8 MB 以内。
# 原分辨率 PNG 直发会把请求体撑到数 MB，审核节点更容易 503。
MAX_COMPANION_FIGURE_EDGE = 1600
MAX_COMPANION_FIGURE_BYTES = 1_800_000
_COMPANION_FIGURE_QUALITIES = (86, 74, 62)

MAX_ARCHIVE_EVENTS_PER_BATCH = 200
VALID_PAPER_STYLES = frozenset(WhiteboardBoard.PaperStyle.values)

_DATA_URL_PNG_RE = re.compile(r"^data:image/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
_SVG_SCRIPT_RE = re.compile(r"<script\b[^>]*>.*?</script>", re.IGNORECASE | re.DOTALL)
_SVG_HANDLER_RE = re.compile(r"""\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.IGNORECASE)
_SVG_JS_HREF_RE = re.compile(r"""((?:xlink:)?href\s*=\s*["'])\s*javascript:[^"']*""", re.IGNORECASE)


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


def _read_scene_json(board: WhiteboardBoard) -> dict[str, Any] | None:
    path = _board_dir(board.pk) / "scene.json"
    if not path.is_file() or path.is_symlink():
        return None
    try:
        if path.stat().st_size > MAX_SVG_BYTES:
            return None
        loaded = json.loads(path.read_text(encoding="utf-8"))
        return loaded if isinstance(loaded, dict) and isinstance(loaded.get("elements"), list) else None
    except (OSError, ValueError):
        return None


def _write_scene_json(board: WhiteboardBoard, scene_json: Any) -> None:
    folder = _board_dir(board.pk)
    target = folder / "scene.json"
    if scene_json is None:
        target.unlink(missing_ok=True)
        return
    if not isinstance(scene_json, dict) or not isinstance(scene_json.get("elements"), list):
        raise WhiteboardError("白板结构化场景数据格式不正确")
    encoded = json.dumps(scene_json, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > MAX_SVG_BYTES:
        raise WhiteboardError("白板结构化场景数据超过 16 MiB 上限", 413)
    _atomic_write(target, encoded)


def _write_preview_png(board: WhiteboardBoard, data_url: str) -> str:
    img = decode_image_data_url(data_url)
    rgba_or_rgb = img.convert("RGBA" if "A" in img.getbands() else "RGB")
    buf = io.BytesIO()
    rgba_or_rgb.save(buf, format="PNG", compress_level=3)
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


_TAG_KIND_LABELS: dict[str, str] = {
    "knowledge": "知识点",
    "method": "解题方法",
    "custom": "自定义",
    "legacy": "历史标签",
}


def _format_tag_scope(scope: Any) -> str:
    if isinstance(scope, dict):
        subs = scope.get("subquestions")
        if isinstance(subs, list) and subs:
            return "第" + "、".join(f"({s})" for s in subs) + "问"
        return ""
    text = str(scope or "").strip()
    return "" if text in {"", "whole"} else text


def _extract_slow_brain_dossier(publication: PublishedQuestion | None) -> dict[str, Any]:
    """Read-only question-bank dossier (answers, AI answers, tags, notes) for backend companion requests."""
    empty: dict[str, Any] = {
        "human_solution": {"answer": "", "analysis": ""},
        "origin_solution": {"answer": "", "analysis": ""},
        "ai_answer": {"answer": "", "analysis": ""},
        "formal_tags": [],
        "ai_suggested_tags": [],
        "note": "",
        "origin": "",
    }
    if publication is None:
        return empty
    pub = library.publication_json(publication, include_tag_details=True)
    raw_content = pub.get("content")
    content: dict[str, Any] = raw_content if isinstance(raw_content, dict) else {}
    raw_sol = pub.get("solution")
    sol: dict[str, Any] = raw_sol if isinstance(raw_sol, dict) else {}
    raw_ai = pub.get("ai_answer")
    ai_raw: dict[str, Any] = raw_ai if isinstance(raw_ai, dict) else {}

    formal_tags: list[str] = []
    seen_formal: set[str] = set()
    for assign in pub.get("tag_assignments") or []:
        if not isinstance(assign, dict) or assign.get("needs_review"):
            continue
        raw_tag_obj = assign.get("tag")
        tag_obj: dict[str, Any] = raw_tag_obj if isinstance(raw_tag_obj, dict) else {}
        name = str(tag_obj.get("name") or "").strip()
        if not name or name in seen_formal:
            continue
        seen_formal.add(name)
        kind_raw = str(tag_obj.get("kind") or "").strip()
        kind = _TAG_KIND_LABELS.get(kind_raw, kind_raw)
        scope = _format_tag_scope(assign.get("scope"))
        meta_parts = [p for p in (kind, scope) if p]
        formal_tags.append(f"{name}（{'·'.join(meta_parts)}）" if meta_parts else name)
    for raw_tag in pub.get("tags") or []:
        name = str(raw_tag or "").strip()
        if name and name not in seen_formal:
            seen_formal.add(name)
            formal_tags.append(name)

    ai_suggested_tags: list[str] = []
    seen_ai: set[str] = set()
    raw_tag_sug = pub.get("tag_suggestion")
    tag_sug: dict[str, Any] = raw_tag_sug if isinstance(raw_tag_sug, dict) else {}
    if str(tag_sug.get("status") or "").strip() not in {"stale", "rejected", "failed"}:
        for entry in tag_sug.get("suggestions") or []:
            if not isinstance(entry, dict):
                continue
            if str(entry.get("decision") or entry.get("status") or "").strip().lower() in {"rejected", "dismissed"}:
                continue
            name = str(entry.get("name") or entry.get("new_name") or entry.get("tag_name") or "").strip()
            if not name or name in seen_ai:
                continue
            seen_ai.add(name)
            kind_raw = str(entry.get("kind") or "").strip()
            kind = _TAG_KIND_LABELS.get(kind_raw, kind_raw)
            scope = _format_tag_scope(entry.get("scope"))
            meta_parts = [p for p in (kind, scope) if p]
            label = f"{name}（{'·'.join(meta_parts)}）" if meta_parts else name
            rationale = str(entry.get("rationale") or "").strip()[:48]
            if rationale:
                label = f"{label}：{rationale}"
            ai_suggested_tags.append(label)

    return {
        "human_solution": {
            "answer": str(sol.get("answer") or "").strip()[:1500],
            "analysis": str(sol.get("analysis") or "").strip()[:3000],
        },
        "origin_solution": {
            "answer": str(content.get("answer") or "").strip()[:1500],
            "analysis": str(content.get("analysis") or "").strip()[:3000],
        },
        "ai_answer": {
            "answer": str(ai_raw.get("answer") or "").strip()[:1500],
            "analysis": str(ai_raw.get("analysis") or "").strip()[:3000],
        },
        "formal_tags": formal_tags[:16],
        "ai_suggested_tags": ai_suggested_tags[:16],
        "note": str(pub.get("note") or "").strip()[:300],
        "origin": str(pub.get("origin") or pub.get("source_filename") or "").strip()[:120],
    }


def _extract_reference_solution(pub_data: dict[str, Any]) -> dict[str, Any]:
    """Extract reference answer & analysis for explicit reveal."""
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


def _public_companion_state(raw_state: Any) -> dict[str, Any]:
    """Project persisted board companion_state safely for browser hydration (no prethink spoilers)."""
    if not isinstance(raw_state, dict):
        return {}
    out = dict(raw_state)
    bb_raw = out.get("blackboard")
    if isinstance(bb_raw, dict):
        bb_copy = dict(bb_raw)
        pt = bb_copy.get("prethink")
        pt_dict = pt if isinstance(pt, dict) else {}
        ready = bool(str(pt_dict.get("verified_solution") or "").strip() or str(pt_dict.get("hint_lv1") or "").strip())
        bb_copy["prethink"] = {"ready": ready, "updated_at": str(pt_dict.get("updated_at") or "").strip()[:40]}
        out["blackboard"] = bb_copy
    return out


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


def _lan_board_metadata(board: WhiteboardBoard) -> dict[str, Any]:
    """局域网设备字段白名单：只返回题面放置标记与笔迹时间线，绝不泄露伴学对话、记忆、预思考或归属元数据。"""
    state = board.companion_state if isinstance(board.companion_state, dict) else {}
    out: dict[str, Any] = {}
    if "question_placed" in state:
        out["question_placed"] = bool(state["question_placed"])
    if isinstance(state.get("stroke_timeline"), list):
        out["stroke_timeline"] = state["stroke_timeline"]
    return out


def _is_lan_board_owner(board: WhiteboardBoard, lan_device: dict[str, Any] | None) -> bool:
    """仅当白板由当前局域网设备创建时返回 True；电脑端与其他设备的白板一律受保护。"""
    if not lan_device:
        return False
    device_id = str(lan_device.get("id") or "").strip()
    if not device_id:
        return False
    state = board.companion_state if isinstance(board.companion_state, dict) else {}
    origin = state.get("_lan_origin")
    if not isinstance(origin, dict):
        return False
    return str(origin.get("device_id") or "").strip() == device_id


def _lan_board_permissions(board: WhiteboardBoard, lan_device: dict[str, Any] | None) -> dict[str, Any]:
    write_enabled = lan_access.is_whiteboard_write_enabled()
    is_owner = _is_lan_board_owner(board, lan_device)
    can_write = bool(write_enabled and is_owner)
    if can_write:
        reason = ""
    elif not write_enabled:
        reason = "当前局域网访问为白板只读模式；如需手写保存，请在电脑端「设置 → 局域网访问」开启手写协作。"
    else:
        reason = "这张白板由电脑端或其他设备创建，受保护不可直接修改；请点「+ 新页」新建自己的演草页。"
    return {
        "read_only": not can_write,
        "can_write": can_write,
        "can_create": write_enabled,
        "can_delete": False,
        "is_owner": is_owner,
        "reason": reason,
    }


def _board_detail_json(
    board: WhiteboardBoard,
    *,
    include_question: bool = True,
    lan: bool = False,
    lan_device: dict[str, Any] | None = None,
) -> dict[str, Any]:
    data = _board_summary_json(board)
    data["svg"] = _read_svg(board)
    scene_json = _read_scene_json(board)
    if scene_json is not None:
        data["scene_json"] = scene_json
    data["companion_state"] = _lan_board_metadata(board) if lan else _public_companion_state(board.companion_state)
    if lan:
        data["lan_access"] = _lan_board_permissions(board, lan_device)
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
        lan_device = getattr(request, "lan_device", None)
        lan = bool(lan_device)
        if lan and not lan_access.is_whiteboard_write_enabled():
            return JsonResponse(
                {
                    "ok": False,
                    "code": "lan_read_only",
                    "error": "当前局域网访问为白板只读模式；如需在手机/平板上手写保存，请在电脑端「设置 → 局域网访问」开启手写协作。",
                },
                status=403,
            )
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
            if bool(payload.get("ensure_latest")) and publication is not None:
                candidates = list(
                    WhiteboardBoard.objects.filter(publication_id=publication.pk).order_by("-updated_at", "-created_at")
                )
                existing: WhiteboardBoard | None = None
                if lan:
                    # 局域网优先续写当前设备自己的草稿页；若本题已有电脑端/其他设备白板则只读展示，避免误建空页。
                    existing = next((row for row in candidates if _is_lan_board_owner(row, lan_device)), None)
                if existing is None and candidates:
                    existing = candidates[0]
                if existing is not None:
                    return JsonResponse(
                        {
                            "ok": True,
                            "created": False,
                            "board": _board_detail_json(existing, lan=lan, lan_device=lan_device),
                        }
                    )
            initial_state: dict[str, Any] = {}
            if lan and lan_device:
                initial_state["_lan_origin"] = {
                    "device_id": str(lan_device.get("id") or ""),
                    "device_name": str(lan_device.get("name") or "")[:40],
                    "created_at": timezone.now().isoformat(),
                }
            sqlite_safety.ensure_connection_matches_disk()
            board = WhiteboardBoard(
                publication=publication, title=title, paper_style=paper_style, companion_state=initial_state
            )
            # Materialize the new page only after validating the uploaded drawing.
            if payload.get("svg"):
                if lan:
                    count = payload.get("stroke_count", 0)
                    if type(count) is not int or not 0 <= count <= 1_000_000:
                        raise WhiteboardError("笔迹计数必须是非负整数")
                    board.stroke_count = count
                    if payload.get("preview_data_url"):
                        _write_preview_png(board, str(payload["preview_data_url"]))
                        board.has_preview = True
                _write_svg(board, str(payload["svg"]))
            board.save(force_insert=True)
            # 新建白板后立即做非阻塞 PASSIVE checkpoint，确保磁盘主库与运行 API 即刻一致
            sqlite_safety.maybe_passive_checkpoint(force=True)
            return JsonResponse(
                {"ok": True, "created": True, "board": _board_detail_json(board, lan=lan, lan_device=lan_device)},
                status=201,
            )
        except WhiteboardError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)

    return HttpResponseNotAllowed(["GET", "POST"])


@csrf_exempt
def board_detail_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """GET: load board + question. PUT/PATCH: save scene/meta. DELETE: delete board."""
    lan_device = getattr(request, "lan_device", None)
    lan = bool(lan_device)
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)

    if request.method == "GET":
        return JsonResponse({"ok": True, "board": _board_detail_json(board, lan=lan, lan_device=lan_device)})

    if request.method in {"PUT", "PATCH"}:
        if lan:
            if not lan_access.is_whiteboard_write_enabled():
                return JsonResponse(
                    {
                        "ok": False,
                        "code": "lan_read_only",
                        "error": "当前局域网访问为白板只读模式；如需在手机/平板上手写保存，请在电脑端「设置 → 局域网访问」开启手写协作。",
                    },
                    status=403,
                )
            if not _is_lan_board_owner(board, lan_device):
                return JsonResponse(
                    {
                        "ok": False,
                        "code": "lan_board_protected",
                        "error": "这张白板由电脑端或其他设备创建，受保护不可直接修改；请点「+ 新页」新建自己的演草页。",
                    },
                    status=403,
                )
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
            if "scene_json" in payload:
                _write_scene_json(board, payload.get("scene_json"))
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
            if isinstance(payload.get("stroke_timeline"), list):
                cleaned_tl: list[dict[str, int]] = []
                for entry in payload["stroke_timeline"][-150:]:
                    if not isinstance(entry, dict):
                        continue
                    try:
                        cleaned_tl.append(
                            {
                                "seq": max(1, int(entry.get("seq") or (len(cleaned_tl) + 1))),
                                "created_at": max(0, int(entry.get("created_at") or 0)),
                                "x": int(round(float(entry.get("x") or 0))),
                                "y": int(round(float(entry.get("y") or 0))),
                                "w": max(0, int(round(float(entry.get("w") or 0)))),
                                "h": max(0, int(round(float(entry.get("h") or 0)))),
                            }
                        )
                    except (TypeError, ValueError):
                        continue
                cstate = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
                cstate["stroke_timeline"] = cleaned_tl
                board.companion_state = cstate
                update_fields.append("companion_state")
            sqlite_safety.ensure_connection_matches_disk()
            board.save(update_fields=list(dict.fromkeys(update_fields)))
            # 高频书写按 2s 节流执行非阻塞 PASSIVE checkpoint，兼顾书写流畅与主库实时一致
            sqlite_safety.maybe_passive_checkpoint(force=False, min_interval_s=2.0)
            archive_snapshot_body: dict[str, Any] | None = None
            archive_reason_raw = str(payload.get("archive_snapshot") or "").strip().lower()
            if archive_reason_raw:
                archive_reason = archive_reason_raw if archive_reason_raw in _ARCHIVE_PAGE_SAVE_REASONS else "periodic"
                archive_snapshot_body = _archive_push_board_snapshot(
                    board, archive_reason, str(payload.get("archive_label") or "")
                )
            board_data = _board_summary_json(board)
            board_data["companion_state"] = (
                _lan_board_metadata(board)
                if lan
                else (board.companion_state if isinstance(board.companion_state, dict) else {})
            )
            if lan:
                board_data["lan_access"] = _lan_board_permissions(board, lan_device)
            result_body: dict[str, Any] = {"ok": True, "board": board_data}
            if archive_snapshot_body is not None:
                result_body["archive_snapshot"] = {
                    "stored": bool(archive_snapshot_body.get("stored")),
                    "duplicate": bool(archive_snapshot_body.get("duplicate")),
                    "snapshot_id": str(archive_snapshot_body.get("snapshot_id") or ""),
                }
            return JsonResponse(result_body)
        except WhiteboardError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)

    if request.method == "DELETE":
        if lan:
            return JsonResponse(
                {
                    "ok": False,
                    "code": "lan_delete_forbidden",
                    "error": "删除白板仅限在电脑端操作，以保护已有演草记录。",
                },
                status=403,
            )
        rejected = _guard(request, json_body=False)
        if rejected:
            return rejected
        sqlite_safety.ensure_connection_matches_disk()
        folder = _board_dir(board.pk)
        board.delete()
        shutil.rmtree(folder, ignore_errors=True)
        # 删除白板后立即做非阻塞 PASSIVE checkpoint，避免删除仅停留在 WAL
        sqlite_safety.maybe_passive_checkpoint(force=True)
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
# Open Sidecar Proxy Layer for Proprietary Companion Engine
# ---------------------------------------------------------------------------


def _format_sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _humanize_sidecar_errors(payload: dict[str, Any]) -> dict[str, Any]:
    """Sidecar 会把上游错误原文直接透传：只把「审核节点 503」翻成人话，其余原样。"""
    for key in ("error", "message", "detail"):
        value = payload.get(key)
        if isinstance(value, str) and value:
            payload[key] = library_ai_settings.humanize_upstream_message(value)
    return payload


def _board_context_payload(board: WhiteboardBoard) -> dict[str, Any]:
    q_label = (
        f"第 {board.publication.number} 题"
        if board.publication and board.publication.number
        else (board.title or "自由白板")
    )
    return {
        "id": str(board.pk),
        "publication_id": str(board.publication_id) if board.publication_id else "",
        "title": board.title,
        "stroke_count": int(board.stroke_count or 0),
        "question_label": q_label,
        "companion_state": dict(board.companion_state) if isinstance(board.companion_state, dict) else {},
    }


def _find_sibling_cached_prethink(board: WhiteboardBoard) -> dict[str, Any] | None:
    if not board.publication_id:
        return None
    siblings = (
        WhiteboardBoard.objects.filter(publication_id=board.publication_id)
        .exclude(pk=board.pk)
        .order_by("-updated_at")[:10]
    )
    for sib in siblings:
        sib_state = sib.companion_state if isinstance(sib.companion_state, dict) else {}
        bb = sib_state.get("blackboard")
        if isinstance(bb, dict) and isinstance(bb.get("prethink"), dict):
            pt = bb["prethink"]
            if str(pt.get("verified_solution") or "").strip() or str(pt.get("hint_lv1") or "").strip():
                return pt
    return None


def _flatten_on_white(image: Image.Image) -> Image.Image:
    """题目配图多为白底线稿：透明/调色板图先合成到白底，避免转 JPEG 变黑。"""
    if image.mode in {"RGBA", "LA"} or (image.mode == "P" and "transparency" in image.info):
        rgba = image.convert("RGBA")
        canvas = Image.new("RGB", rgba.size, (255, 255, 255))
        canvas.paste(rgba, mask=rgba.getchannel("A"))
        return canvas
    return image.convert("RGB")


def _encode_companion_figure(path: Path) -> str | None:
    """把一张题图压成可直接发给模型的紧凑 data URL（WebP 优先，JPEG 兜底）。

    Sidecar 会把这些 data URL 原样塞进模型请求，所以这里先等比缩到
    ``MAX_COMPANION_FIGURE_EDGE``，再逐级降质直到体积达标；都超标时返回最小的一版，
    宁可略大也不丢题图。
    """
    try:
        with Image.open(path) as opened:
            img = _flatten_on_white(opened)
            width, height = img.size
            longest = max(width, height)
            if longest > MAX_COMPANION_FIGURE_EDGE:
                scale = MAX_COMPANION_FIGURE_EDGE / float(longest)
                img = img.resize(
                    (max(1, round(width * scale)), max(1, round(height * scale))), Image.Resampling.LANCZOS
                )
            smallest: tuple[int, str] | None = None
            for fmt, mime in (("WEBP", "image/webp"), ("JPEG", "image/jpeg")):
                for quality in _COMPANION_FIGURE_QUALITIES:
                    buf = io.BytesIO()
                    try:
                        img.save(buf, format=fmt, quality=quality, optimize=True)
                    except (OSError, ValueError):
                        break
                    raw = buf.getvalue()
                    if len(raw) <= MAX_COMPANION_FIGURE_BYTES:
                        return f"data:{mime};base64," + base64.b64encode(raw).decode("ascii")
                    data_url = f"data:{mime};base64," + base64.b64encode(raw).decode("ascii")
                    if smallest is None or len(raw) < smallest[0]:
                        smallest = (len(raw), data_url)
    except (OSError, UnidentifiedImageError):
        return None
    return smallest[1] if smallest else None


def _collect_raw_prethink_figures(publication: PublishedQuestion | None) -> list[str]:
    """Read up to MAX_PRETHINK_IMAGES stem figure files as compact data URLs."""
    if publication is None:
        return []
    directory = Path(settings.DATA_ROOT) / "library" / str(publication.pk)
    content = publication.content if isinstance(publication.content, dict) else {}
    paths: list[Path] = []
    for entry in content.get("question_images") or []:
        if isinstance(entry, dict) and entry.get("file"):
            p = directory / str(entry["file"])
            if p.is_file():
                paths.append(p)
    for entry in content.get("figures") or []:
        if not isinstance(entry, dict) or not entry.get("file"):
            continue
        if str(entry.get("position") or "").strip().lower() == "answer":
            continue
        p = directory / str(entry["file"])
        if p.is_file():
            paths.append(p)
    urls: list[str] = []
    seen: set[Path] = set()
    for path in paths:
        if path in seen or len(urls) >= MAX_PRETHINK_IMAGES:
            continue
        seen.add(path)
        data_url = _encode_companion_figure(path)
        if data_url:
            urls.append(data_url)
    return urls


def _persist_companion_state(
    board: WhiteboardBoard, next_state: dict[str, Any], *, expected_stroke_count: int | None = None
) -> None:
    """Atomically save updated companion_state while preserving concurrent prethink and guarding board edits."""
    board.refresh_from_db(fields=["companion_state", "stroke_count", "updated_at"])
    current = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
    merged = dict(next_state)
    raw_cur_bb = current.get("blackboard")
    cur_bb: dict[str, Any] = raw_cur_bb if isinstance(raw_cur_bb, dict) else {}
    raw_next_bb = merged.get("blackboard")
    next_bb: dict[str, Any] = dict(raw_next_bb) if isinstance(raw_next_bb, dict) else {}
    raw_cur_pt = cur_bb.get("prethink")
    cur_pt: dict[str, Any] = raw_cur_pt if isinstance(raw_cur_pt, dict) else {}
    raw_next_pt = next_bb.get("prethink")
    next_pt: dict[str, Any] = raw_next_pt if isinstance(raw_next_pt, dict) else {}
    has_next_pt = bool(
        str(next_pt.get("verified_solution") or "").strip() or str(next_pt.get("hint_lv1") or "").strip()
    )
    has_cur_pt = bool(str(cur_pt.get("verified_solution") or "").strip() or str(cur_pt.get("hint_lv1") or "").strip())
    if not has_next_pt and has_cur_pt:
        next_bb["prethink"] = cur_pt
        merged["blackboard"] = next_bb
    # P1.4 并发防污染保护：若生成期间画布已被修改（笔数发生变化），禁止把旧图核验结果盖章到新画布版本上
    if expected_stroke_count is not None and int(board.stroke_count or 0) != int(expected_stroke_count):
        ps_raw = next_bb.get("problem_state")
        if isinstance(ps_raw, dict):
            ps_mut = dict(ps_raw)
            bv = dict(ps_mut.get("board_version") or {})
            bv["vision_verified"] = False
            bv["stroke_count"] = int(board.stroke_count or 0)
            ps_mut["board_version"] = bv
            vfacts = []
            for item in ps_mut.get("verified_facts") or []:
                if not isinstance(item, dict):
                    continue
                cloned = dict(item)
                if cloned.get("source_type") != "question_condition" and cloned.get("scope") != "question":
                    if cloned.get("status", "active") == "active":
                        cloned["status"] = "stale"
                        cloned["stale"] = True
                vfacts.append(cloned)
            ps_mut["verified_facts"] = vfacts
            ps_mut["unverified_hypotheses"] = []
            next_bb["problem_state"] = ps_mut
            merged["blackboard"] = next_bb
    if "question_placed" in current and "question_placed" not in merged:
        merged["question_placed"] = current["question_placed"]
    if "stroke_timeline" in current:
        cur_tl = current.get("stroke_timeline")
        next_tl = merged.get("stroke_timeline")
        if isinstance(cur_tl, list) and (not isinstance(next_tl, list) or len(cur_tl) >= len(next_tl)):
            merged["stroke_timeline"] = cur_tl
    sqlite_safety.ensure_connection_matches_disk()
    board.companion_state = merged
    board.save(update_fields=["companion_state", "updated_at"])
    sqlite_safety.maybe_passive_checkpoint(force=False, min_interval_s=2.0)


def _merge_prethink_patch(board: WhiteboardBoard, prethink: dict[str, Any]) -> None:
    """Atomically merge silent background prethink without overwriting newer tips or transcript."""
    board.refresh_from_db(fields=["companion_state"])
    fresh_state = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
    raw_fresh_bb = fresh_state.get("blackboard")
    fresh_bb: dict[str, Any] = dict(raw_fresh_bb) if isinstance(raw_fresh_bb, dict) else {}
    fresh_bb["prethink"] = prethink
    raw_digest = fresh_bb.get("digest")
    cur_digest: dict[str, Any] = dict(raw_digest) if isinstance(raw_digest, dict) else {}
    if not cur_digest.get("verified_facts") and prethink.get("problem_structure"):
        cur_digest["verified_facts"] = str(prethink["problem_structure"])[:200]
    if not cur_digest.get("holding_back") and prethink.get("common_traps"):
        cur_digest["holding_back"] = str(prethink["common_traps"])[:120]
    if not cur_digest.get("next_step_clue") and prethink.get("hint_lv1"):
        cur_digest["next_step_clue"] = str(prethink["hint_lv1"])[:140]
    if any(cur_digest.get(k) for k in ("verified_facts", "holding_back", "next_step_clue")):
        if not cur_digest.get("updated_at"):
            cur_digest["updated_at"] = str(prethink.get("updated_at") or "")
        fresh_bb["digest"] = cur_digest
    fresh_state["blackboard"] = fresh_bb
    board.companion_state = fresh_state
    board.save(update_fields=["companion_state", "updated_at"])


def companion_status_payload() -> dict[str, Any]:
    from . import plugins

    if not companion_client.is_configured():
        if not (plugins.is_companion_enabled() and plugins.ensure_companion_running(raise_on_fail=False)):
            return companion_client.unavailable_status_payload()
    try:
        brains_meta, _ = companion_client.resolve_brains_context(include_keys=False)
        status_code, body = companion_client.request_json(
            "POST", "/v1/status", {"brains_meta": brains_meta}, timeout=(3.0, 10.0)
        )
        if status_code == 200 and body.get("ok"):
            reason = str(brains_meta.get("fast_fallback_reason") or "")
            body["fast_fallback_reason"] = reason
            if isinstance(body.get("fast_brain"), dict):
                body["fast_brain"]["fallback_reason"] = reason
            return body
    except companion_client.SidecarUnavailableError:
        pass
    return companion_client.unavailable_status_payload()


def companion_settings_payload() -> dict[str, Any] | None:
    """Return companion settings snapshot for plugin settings & ``/api/settings/api-config``, or ``None`` if absent."""
    from . import plugins

    if not companion_client.is_configured():
        if not (plugins.is_companion_enabled() and plugins.ensure_companion_running(raise_on_fail=False)):
            return None
    try:
        brains_meta, _ = companion_client.resolve_brains_context(include_keys=False)
        status_code, body = companion_client.request_json(
            "POST",
            "/v1/settings/payload",
            {"brains_meta": brains_meta, "engines": companion_client.build_engines_catalog()},
            timeout=(3.0, 10.0),
        )
        if status_code == 200:
            from . import intake_agent_settings
            from .version import APP_VERSION

            body["override_key"] = plugins.load_companion_override_key(include_secret=False)
            body["intake"] = intake_agent_settings.public()
            reason = str(brains_meta.get("fast_fallback_reason") or "")
            if isinstance(body.get("status"), dict):
                body["status"]["fast_fallback_reason"] = reason
                if isinstance(body["status"].get("fast_brain"), dict):
                    body["status"]["fast_brain"]["fallback_reason"] = reason
            live_ver = str((body.get("status") or {}).get("engine_version") or "").strip()
            body["plugin_version"] = plugins.get_plugin_version(plugins.PLUGIN_COMPANION) or live_ver
            body["app_version"] = APP_VERSION
            return body
    except companion_client.SidecarUnavailableError:
        return None
    return None


def validate_companion_settings(
    payload: dict[str, Any], *, pending_cred_ops: dict[str, Any] | None = None
) -> dict[str, Any]:
    try:
        val_ctx = companion_client.build_validation_context(pending_cred_ops)
        status_code, body = companion_client.request_json(
            "POST", "/v1/settings/validate", {"payload": payload, **val_ctx}, timeout=(3.0, 10.0)
        )
    except companion_client.SidecarUnavailableError as exc:
        raise WhiteboardError(str(exc), status=exc.status) from exc
    if status_code != 200 or not body.get("ok"):
        raise WhiteboardError(str(body.get("error") or "伴学配置校验失败"), status=status_code)
    normalized = body.get("normalized")
    return normalized if isinstance(normalized, dict) else {}


def save_companion_settings(
    payload: dict[str, Any], *, pending_cred_ops: dict[str, Any] | None = None
) -> dict[str, Any]:
    try:
        val_ctx = companion_client.build_validation_context(pending_cred_ops)
        brains_meta, _ = companion_client.resolve_brains_context(include_keys=False)
        status_code, body = companion_client.request_json(
            "POST",
            "/v1/settings/save",
            {"payload": payload, **val_ctx, "brains_meta": brains_meta},
            timeout=(3.0, 10.0),
        )
    except companion_client.SidecarUnavailableError as exc:
        raise WhiteboardError(str(exc), status=exc.status) from exc
    if status_code != 200 or not body.get("ok"):
        raise WhiteboardError(str(body.get("error") or "伴学配置保存失败"), status=status_code)
    saved = body.get("settings")
    return saved if isinstance(saved, dict) else {}


def companion_status_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    return JsonResponse(companion_status_payload())


@csrf_exempt
def companion_settings_view(request: HttpRequest) -> HttpResponse:
    if request.method == "GET":
        snap = companion_settings_payload()
        if snap is None:
            return JsonResponse({"ok": False, "engine_installed": False, "error": "未安装独立伴学引擎模块"}, status=503)
        return JsonResponse({"ok": True, **snap})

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


@csrf_exempt
def companion_test_view(request: HttpRequest) -> HttpResponse:
    """Lightweight non-blocking model connectivity test for companion fast/slow models."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        payload = _json_body(request)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    provider = str(payload.get("provider") or "").strip()
    model = str(payload.get("model") or "").strip()
    role = "slow" if str(payload.get("role") or "").strip() == "slow" else "fast"
    result = companion_client.test_companion_model(provider, model, role=role)
    return JsonResponse(result, status=200)


@csrf_exempt
def companion_cancel_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """立即通知伴学 Sidecar 中止指定 request_id 的在途上游模型请求。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        payload = _json_body(request)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    req_id = str(payload.get("request_id") or "").strip()[:80]
    if not req_id:
        return JsonResponse({"ok": True, "cancelled": False, "reason": "missing_request_id"})
    try:
        status_code, body = companion_client.request_json(
            "POST", "/v1/check/cancel", {"request_id": req_id, "board_id": str(board_id)}, timeout=(3, 5)
        )
        return JsonResponse(body if isinstance(body, dict) else {"ok": True}, status=status_code)
    except companion_client.SidecarUnavailableError:
        return JsonResponse({"ok": True, "cancelled": False, "reason": "sidecar_unavailable"})


@csrf_exempt
def companion_check_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """Proxy whiteboard companion check (sync JSON or SSE streaming) to the closed-source Sidecar."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)
    initial_stroke_count = int(board.stroke_count or 0)
    try:
        payload = _json_body(request)
        quoted_tip_id = str(payload.get("quoted_tip_id") or "").strip()[:80]
        quoted_text = str(payload.get("quoted_text") or "").strip()[:600]
        if quoted_tip_id or quoted_text:
            payload["quoted_tip_id"] = quoted_tip_id
            payload["quoted_text"] = quoted_text
        if payload.get("stream") is True and not str(payload.get("request_id") or "").strip():
            payload["request_id"] = f"req_{uuid.uuid4().hex[:14]}"
        req_id = str(payload.get("request_id") or "").strip()
        brains_meta, brains_exec = companion_client.resolve_brains_context(include_keys=True)
        sidecar_req = {
            "board": _board_context_payload(board),
            "question": _question_payload_for_whiteboard(board.publication),
            "dossier": _extract_slow_brain_dossier(board.publication) if board.publication else None,
            "cached_prethink": _find_sibling_cached_prethink(board),
            "payload": payload,
            "brains": brains_exec,
            "brains_meta": brains_meta,
        }
        if payload.get("stream") is True:
            upstream = companion_client.open_stream("POST", "/v1/check", sidecar_req)
            if (
                upstream.status_code != 200
                or "text/event-stream" not in str(upstream.headers.get("Content-Type") or "").lower()
            ):
                try:
                    err_body = upstream.json()
                except ValueError:
                    err_body = {"ok": False, "error": f"伴学引擎响应异常（HTTP {upstream.status_code}）"}
                finally:
                    upstream.close()
                return JsonResponse(_humanize_sidecar_errors(err_body), status=int(upstream.status_code))

            def _proxy_sse() -> Iterator[str]:
                saw_terminal = False
                try:
                    for ev_name, ev_data in companion_client.iter_sse_events(upstream):
                        if ev_name == "_state":
                            next_state = ev_data.get("companion_state")
                            if isinstance(next_state, dict):
                                _persist_companion_state(board, next_state, expected_stroke_count=initial_stroke_count)
                            continue
                        if ev_name in {"done", "error"}:
                            saw_terminal = True
                        yield _format_sse(ev_name, _humanize_sidecar_errors(ev_data))
                finally:
                    upstream.close()
                    if not saw_terminal and req_id:
                        try:
                            companion_client.request_json(
                                "POST",
                                "/v1/check/cancel",
                                {"request_id": req_id, "board_id": str(board_id)},
                                timeout=(2, 3),
                            )
                        except Exception:  # noqa: BLE001
                            pass

            request.META["HTTP_ACCEPT_ENCODING"] = ""
            stream_resp = StreamingHttpResponse(_proxy_sse(), content_type="text/event-stream; charset=utf-8")
            stream_resp["Cache-Control"] = "no-cache, no-transform"
            stream_resp["X-Accel-Buffering"] = "no"
            return stream_resp

        status_code, body = companion_client.request_json("POST", "/v1/check", sidecar_req)
        next_state = body.pop("_state_update", None)
        if status_code == 200 and isinstance(next_state, dict):
            _persist_companion_state(board, next_state, expected_stroke_count=initial_stroke_count)
        return JsonResponse(_humanize_sidecar_errors(body), status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def companion_prethink_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)
    if board.publication is None:
        return JsonResponse({"ok": True, "skipped": True, "reason": "no_question", "silent": True})
    if not companion_client.is_configured():
        return JsonResponse({"ok": True, "skipped": True, "reason": "engine_unavailable", "silent": True})
    try:
        brains_meta, brains_exec = companion_client.resolve_brains_context(include_keys=True)
        sidecar_req = {
            "board": _board_context_payload(board),
            "question": _question_payload_for_whiteboard(board.publication),
            "dossier": _extract_slow_brain_dossier(board.publication),
            "cached_prethink": _find_sibling_cached_prethink(board),
            "raw_figure_data_urls": _collect_raw_prethink_figures(board.publication),
            "brains": brains_exec,
            "brains_meta": brains_meta,
        }
        status_code, body = companion_client.request_json("POST", "/v1/prethink", sidecar_req)
        patch = body.pop("_prethink_patch", None)
        if status_code == 200 and isinstance(patch, dict):
            _merge_prethink_patch(board, patch)
        return JsonResponse(_humanize_sidecar_errors(body), status=status_code)
    except companion_client.SidecarUnavailableError:
        return JsonResponse(
            {"ok": True, "ready": False, "skipped": True, "reason": "engine_unavailable", "silent": True}
        )


@csrf_exempt
def companion_memory_view(request: HttpRequest) -> HttpResponse:
    if request.method not in {"GET", "PUT", "PATCH", "POST", "DELETE"}:
        return HttpResponseNotAllowed(["GET", "PUT", "PATCH", "POST", "DELETE"])
    if request.method != "GET":
        rejected = _guard(request, json_body=request.method != "DELETE")
        if rejected:
            return rejected
    try:
        payload = _json_body(request) if (request.method != "GET" and request.body) else None
        status_code, body = companion_client.request_json(request.method, "/v1/memory", payload)
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def companion_memory_item_view(request: HttpRequest, item_id: str) -> HttpResponse:
    if request.method not in {"PATCH", "PUT", "DELETE"}:
        return HttpResponseNotAllowed(["PATCH", "PUT", "DELETE"])
    rejected = _guard(request, json_body=request.method != "DELETE")
    if rejected:
        return rejected
    try:
        payload = _json_body(request) if request.method != "DELETE" else None
        encoded_id = urllib.parse.quote(item_id, safe="")
        status_code, body = companion_client.request_json(request.method, f"/v1/memory/{encoded_id}", payload)
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def companion_memory_suppressed_item_view(request: HttpRequest, suppression_id: str) -> HttpResponse:
    """撤销某条已被学习者删除或纠正的 AI 判断抑制记录。"""
    if request.method != "DELETE":
        return HttpResponseNotAllowed(["DELETE"])
    rejected = _guard(request, json_body=False)
    if rejected:
        return rejected
    try:
        encoded_id = urllib.parse.quote(suppression_id, safe="")
        status_code, body = companion_client.request_json("DELETE", f"/v1/memory/suppressed/{encoded_id}")
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def companion_memory_dream_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    force = False
    try:
        payload = _json_body(request)
        force = bool(payload.get("force", False))
        raw_board_id = str(payload.get("board_id") or "").strip()
        recent_dialogue: list[dict[str, str]] = []
        recent_digest: dict[str, Any] = {}
        board_id = ""
        if raw_board_id:
            try:
                uid = uuid.UUID(raw_board_id)
                board = WhiteboardBoard.objects.filter(pk=uid).first()
                if board is not None:
                    board_id = str(board.pk)
                    cstate = board.companion_state if isinstance(board.companion_state, dict) else {}
                    raw_bb = cstate.get("blackboard")
                    bb: dict[str, Any] = raw_bb if isinstance(raw_bb, dict) else {}
                    recent_dialogue = list(bb.get("transcript") or [])
                    raw_digest = bb.get("digest")
                    if isinstance(raw_digest, dict):
                        recent_digest = dict(raw_digest)
            except ValueError:
                pass
        brains_meta, brains_exec = companion_client.resolve_brains_context(include_keys=True)
        status_code, body = companion_client.request_json(
            "POST",
            "/v1/memory/dream",
            {
                "force": force,
                "trigger": payload.get("trigger"),
                "board_id": board_id,
                "recent_dialogue": recent_dialogue,
                "recent_digest": recent_digest,
                "brains": brains_exec,
                "brains_meta": brains_meta,
            },
        )
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        if force:
            return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)
        return JsonResponse({"ok": True, "skipped": True, "reason": "engine_unavailable", "silent": True})


@csrf_exempt
def companion_stickers_view(request: HttpRequest) -> HttpResponse:
    if request.method == "GET":
        try:
            status_code, body = companion_client.request_json("GET", "/v1/stickers")
            return JsonResponse(body, status=status_code)
        except companion_client.SidecarUnavailableError as exc:
            return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)

    if request.method in {"PUT", "PATCH"}:
        rejected = _guard(request)
        if rejected:
            return rejected
        try:
            payload = _json_body(request)
            status_code, body = companion_client.request_json(request.method, "/v1/stickers", payload)
            return JsonResponse(body, status=status_code)
        except WhiteboardError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
        except companion_client.SidecarUnavailableError as exc:
            return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)

    if request.method == "POST":
        content_type = str(request.META.get("CONTENT_TYPE") or "").lower()
        is_multipart = "multipart/form-data" in content_type
        rejected = _guard(request, json_body=not is_multipart)
        if rejected:
            return rejected
        try:
            if is_multipart:
                uploaded = request.FILES.get("file")
                if uploaded is None:
                    raise WhiteboardError("请选择要上传的表情包图片文件")
                if uploaded.size > MAX_UPLOAD_BYTES:
                    raise WhiteboardError("单张表情包不能超过 4 MB", 413)
                raw_bytes = uploaded.read()
                raw_personas = str(request.POST.get("personas") or "").strip()
                want_auto_tag = str(request.POST.get("auto_tag") or "").strip().lower() in {"1", "true", "yes"}
                sidecar_payload: dict[str, Any] = {
                    "image_b64": base64.b64encode(raw_bytes).decode("ascii"),
                    "emotion": str(request.POST.get("emotion") or "").strip(),
                    "emotion_tags": request.POST.get("emotion_tags") or "",
                    "content_tags": request.POST.get("content_tags") or "",
                    "caption": str(request.POST.get("caption") or "").strip(),
                    "personas": [p.strip() for p in raw_personas.split(",") if p.strip()] if raw_personas else [],
                    "pinned": str(request.POST.get("pinned") or "").strip().lower() in {"1", "true", "yes"},
                    "auto_tag": want_auto_tag,
                }
            else:
                sidecar_payload = _json_body(request)
                want_auto_tag = bool(sidecar_payload.get("auto_tag", False))

            if want_auto_tag:
                _meta, brains_exec = companion_client.resolve_brains_context(include_keys=True)
                sidecar_payload["brains"] = brains_exec
            status_code, body = companion_client.request_json("POST", "/v1/stickers", sidecar_payload)
            return JsonResponse(body, status=status_code)
        except WhiteboardError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
        except companion_client.SidecarUnavailableError as exc:
            return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)

    return HttpResponseNotAllowed(["GET", "PUT", "PATCH", "POST"])


@csrf_exempt
def companion_sticker_item_view(request: HttpRequest, sticker_id: str) -> HttpResponse:
    if request.method not in {"PATCH", "PUT", "DELETE"}:
        return HttpResponseNotAllowed(["PATCH", "PUT", "DELETE"])
    rejected = _guard(request, json_body=request.method != "DELETE")
    if rejected:
        return rejected
    try:
        payload = _json_body(request) if request.method != "DELETE" else None
        encoded_id = urllib.parse.quote(sticker_id, safe="")
        status_code, body = companion_client.request_json(request.method, f"/v1/stickers/{encoded_id}", payload)
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def companion_sticker_autotag_view(request: HttpRequest, sticker_id: str) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request, json_body=False)
    if rejected:
        return rejected
    try:
        _meta, brains_exec = companion_client.resolve_brains_context(include_keys=True)
        encoded_id = urllib.parse.quote(sticker_id, safe="")
        status_code, body = companion_client.request_json(
            "POST", f"/v1/stickers/{encoded_id}/auto-tag", {"brains": brains_exec}
        )
        return JsonResponse(body, status=status_code)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


def companion_sticker_file_view(request: HttpRequest, sticker_id: str) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        encoded_id = urllib.parse.quote(sticker_id, safe="")
        status_code, raw, mime, cache = companion_client.request_bytes(f"/v1/stickers/files/{encoded_id}")
        resp = HttpResponse(raw, status=status_code, content_type=mime)
        resp["Cache-Control"] = cache
        return resp
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=404)


_HW_ENTRY_ID_RE = re.compile(r"^hw_[a-f0-9]{12}$")
_HW_SAMPLE_ID_RE = re.compile(r"^smp_[a-f0-9]{12}(?:\.png)?$")


def _guard_handwriting_local_only(request: HttpRequest) -> HttpResponse | None:
    if getattr(request, "lan_device", None):
        return JsonResponse({"ok": False, "error": "仅限本机访问"}, status=403)
    from . import plugins

    if not companion_client.is_configured():
        if plugins.is_companion_enabled():
            plugins.ensure_companion_running(raise_on_fail=False)
    return None


@csrf_exempt
def companion_handwriting_view(request: HttpRequest) -> HttpResponse:
    lan_block = _guard_handwriting_local_only(request)
    if lan_block is not None:
        return lan_block
    if request.method == "GET":
        try:
            status_code, body = companion_client.request_json("GET", "/v1/handwriting")
            return JsonResponse(body, status=status_code)
        except companion_client.SidecarUnavailableError as exc:
            return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)
    if request.method == "POST":
        rejected = _guard(request)
        if rejected:
            return rejected
        try:
            payload = _json_body(request)
            status_code, body = companion_client.request_json("POST", "/v1/handwriting", payload)
            return JsonResponse(body, status=status_code)
        except WhiteboardError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
        except companion_client.SidecarUnavailableError as exc:
            return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)
    return HttpResponseNotAllowed(["GET", "POST"])


@csrf_exempt
def companion_handwriting_item_view(request: HttpRequest, entry_id: str) -> HttpResponse:
    lan_block = _guard_handwriting_local_only(request)
    if lan_block is not None:
        return lan_block
    if request.method not in {"PATCH", "PUT", "DELETE"}:
        return HttpResponseNotAllowed(["PATCH", "PUT", "DELETE"])
    if not _HW_ENTRY_ID_RE.fullmatch(str(entry_id or "").strip()):
        return JsonResponse({"ok": False, "error": "无效的字迹条目编号"}, status=404)
    rejected = _guard(request, json_body=request.method != "DELETE")
    if rejected:
        return rejected
    try:
        payload = _json_body(request) if request.method != "DELETE" else None
        encoded_id = urllib.parse.quote(entry_id.strip(), safe="")
        status_code, body = companion_client.request_json(request.method, f"/v1/handwriting/{encoded_id}", payload)
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


def companion_handwriting_sample_view(request: HttpRequest, sample_id: str) -> HttpResponse:
    lan_block = _guard_handwriting_local_only(request)
    if lan_block is not None:
        return lan_block
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    clean_id = str(sample_id or "").strip()
    if not _HW_SAMPLE_ID_RE.fullmatch(clean_id):
        return JsonResponse({"ok": False, "error": "无效的手写样本编号"}, status=404)
    try:
        encoded_id = urllib.parse.quote(clean_id, safe="")
        status_code, raw, mime, cache = companion_client.request_bytes(f"/v1/handwriting/samples/{encoded_id}")
        resp = HttpResponse(raw, status=status_code, content_type=mime)
        resp["Cache-Control"] = cache
        return resp
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=404)


def companion_handwriting_sheet_view(request: HttpRequest) -> HttpResponse:
    lan_block = _guard_handwriting_local_only(request)
    if lan_block is not None:
        return lan_block
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    raw_syms = str(request.GET.get("symbols") or "").strip()[:120]
    path = (
        f"/v1/handwriting/sheet.png?{urllib.parse.urlencode({'symbols': raw_syms})}"
        if raw_syms
        else "/v1/handwriting/sheet.png"
    )
    try:
        status_code, raw, mime, cache = companion_client.request_bytes(path)
        resp = HttpResponse(raw, status=status_code, content_type=mime)
        resp["Cache-Control"] = cache
        return resp
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=404)


@csrf_exempt
def companion_handwriting_distill_view(request: HttpRequest) -> HttpResponse:
    lan_block = _guard_handwriting_local_only(request)
    if lan_block is not None:
        return lan_block
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        payload = _json_body(request)
        _meta, brains_exec = companion_client.resolve_brains_context(include_keys=True)
        payload["brains"] = brains_exec
        status_code, body = companion_client.request_json(
            "POST", "/v1/handwriting/distill", payload, timeout=(5.0, 90.0)
        )
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def companion_handwriting_quiz_view(request: HttpRequest) -> HttpResponse:
    lan_block = _guard_handwriting_local_only(request)
    if lan_block is not None:
        return lan_block
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        payload = _json_body(request)
        mode = str(payload.get("mode") or "local").strip().lower()
        if mode == "vlm":
            _meta, brains_exec = companion_client.resolve_brains_context(include_keys=True)
            payload["brains"] = brains_exec
        status_code, body = companion_client.request_json("POST", "/v1/handwriting/quiz", payload, timeout=(5.0, 90.0))
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def companion_handwriting_feedback_view(request: HttpRequest) -> HttpResponse:
    lan_block = _guard_handwriting_local_only(request)
    if lan_block is not None:
        return lan_block
    if request.method not in {"POST", "DELETE"}:
        return HttpResponseNotAllowed(["POST", "DELETE"])
    rejected = _guard(request, json_body=request.method == "POST")
    if rejected:
        return rejected
    try:
        if request.method == "POST":
            payload = _json_body(request)
            status_code, body = companion_client.request_json("POST", "/v1/handwriting/feedback", payload)
            return JsonResponse(body, status=status_code)
        ev_id = str(request.GET.get("id") or "").strip()[:48]
        path = (
            f"/v1/handwriting/feedback?{urllib.parse.urlencode({'id': ev_id})}" if ev_id else "/v1/handwriting/feedback"
        )
        status_code, body = companion_client.request_json("DELETE", path)
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


@csrf_exempt
def companion_avatar_view(request: HttpRequest) -> HttpResponse:
    if request.method == "POST":
        content_type = str(request.META.get("CONTENT_TYPE") or "").lower()
        is_multipart = "multipart/form-data" in content_type
        rejected = _guard(request, json_body=not is_multipart)
        if rejected:
            return rejected
        try:
            brains_meta, _ = companion_client.resolve_brains_context(include_keys=False)
            upload = request.FILES.get("file") if is_multipart else None
            if upload is not None:
                raw_bytes = upload.read(MAX_UPLOAD_BYTES + 1)
                sidecar_payload: dict[str, Any] = {
                    "image_b64": base64.b64encode(raw_bytes).decode("ascii"),
                    "brains_meta": brains_meta,
                }
            else:
                payload = _json_body(request)
                sidecar_payload = {"data_url": str(payload.get("data_url") or ""), "brains_meta": brains_meta}
            status_code, body = companion_client.request_json("POST", "/v1/avatar", sidecar_payload)
            return JsonResponse(body, status=status_code)
        except WhiteboardError as exc:
            return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
        except companion_client.SidecarUnavailableError as exc:
            return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)

    if request.method == "DELETE":
        rejected = _guard(request, json_body=False)
        if rejected:
            return rejected
        try:
            brains_meta, _ = companion_client.resolve_brains_context(include_keys=False)
            status_code, body = companion_client.request_json("DELETE", "/v1/avatar", {"brains_meta": brains_meta})
            return JsonResponse(body, status=status_code)
        except companion_client.SidecarUnavailableError as exc:
            return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)

    return HttpResponseNotAllowed(["POST", "DELETE"])


def companion_avatar_file_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        status_code, raw, mime, cache = companion_client.request_bytes("/v1/avatar/file")
        resp = HttpResponse(raw, status=status_code, content_type=mime)
        resp["Cache-Control"] = cache
        return resp
    except companion_client.SidecarUnavailableError:
        return JsonResponse({"ok": False, "error": "当前未设置自定义头像"}, status=404)


@csrf_exempt
def companion_usage_view(request: HttpRequest) -> HttpResponse:
    """Proxy end-user-safe companion token usage ledger (always available when companion plugin runs)."""
    if request.method not in {"GET", "DELETE"}:
        return HttpResponseNotAllowed(["GET", "DELETE"])
    if request.method == "DELETE":
        rejected = _guard(request, json_body=False)
        if rejected:
            return rejected
    from . import plugins

    if not companion_client.is_configured():
        if plugins.is_companion_enabled():
            plugins.ensure_companion_running(raise_on_fail=False)
    try:
        if request.method == "DELETE":
            status_code, body = companion_client.request_json("DELETE", "/v1/usage", timeout=(3.0, 15.0))
            return JsonResponse(body, status=status_code)
        params: dict[str, str] = {}
        raw_days = str(request.GET.get("days") or "").strip()
        if raw_days:
            try:
                params["days"] = str(max(0, min(365, int(raw_days))))
            except ValueError:
                pass
        raw_limit = str(request.GET.get("limit") or "").strip()
        if raw_limit:
            try:
                params["limit"] = str(max(1, min(500, int(raw_limit))))
            except ValueError:
                pass
        raw_board = str(request.GET.get("board_id") or "").strip()[:64]
        if raw_board:
            params["board_id"] = raw_board
        qs = urllib.parse.urlencode(params)
        path = f"/v1/usage?{qs}" if qs else "/v1/usage"
        status_code, body = companion_client.request_json("GET", path, timeout=(3.0, 15.0))
        return JsonResponse(body, status=status_code)
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


def companion_usage_export_view(request: HttpRequest) -> HttpResponse:
    """Download companion usage ledger as UTF-8 CSV for transparent billing reconciliation."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    from . import plugins

    if not companion_client.is_configured():
        if plugins.is_companion_enabled():
            plugins.ensure_companion_running(raise_on_fail=False)
    params: dict[str, str] = {}
    raw_days = str(request.GET.get("days") or "").strip()
    if raw_days:
        try:
            params["days"] = str(max(0, min(365, int(raw_days))))
        except ValueError:
            pass
    raw_board = str(request.GET.get("board_id") or "").strip()[:64]
    if raw_board:
        params["board_id"] = raw_board
    qs = urllib.parse.urlencode(params)
    path = f"/v1/usage/export.csv?{qs}" if qs else "/v1/usage/export.csv"
    try:
        status_code, raw, mime, cache = companion_client.request_bytes(path, timeout=(3.0, 20.0))
        resp = HttpResponse(raw, status=status_code, content_type=mime)
        resp["Cache-Control"] = cache
        if status_code == 200:
            resp["Content-Disposition"] = 'attachment; filename="tiyouju-companion-usage.csv"'
        return resp
    except companion_client.SidecarUnavailableError as exc:
        return JsonResponse({"ok": False, "engine_installed": False, "error": str(exc)}, status=exc.status)


def companion_monitor_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    if not companion_client.is_configured():
        return JsonResponse({"ok": False, "error": "not_found"}, status=404)
    board_id = str(request.GET.get("board_id") or "").strip()
    try:
        limit = max(1, min(60, int(request.GET.get("limit") or 40)))
    except (TypeError, ValueError):
        limit = 40
    recent_boards = list(
        WhiteboardBoard.objects.select_related("publication").order_by("-updated_at", "-created_at")[:15]
    )
    selected_board: WhiteboardBoard | None = None
    if board_id:
        try:
            uid = uuid.UUID(board_id)
            selected_board = WhiteboardBoard.objects.select_related("publication").filter(pk=uid).first()
        except ValueError:
            selected_board = None
    if selected_board is None and recent_boards:
        selected_board = recent_boards[0]

    selected_payload: dict[str, Any] | None = None
    if selected_board is not None:
        pub = selected_board.publication
        q_summary = None
        if pub is not None:
            q_payload = _question_payload_for_whiteboard(pub) or {}
            content = q_payload.get("content") or {}
            ref = q_payload.get("reference_solution") or {}
            q_summary = {
                "id": str(pub.pk),
                "number": pub.number,
                "question_type": q_payload.get("question_type") or "",
                "question_type_label": q_payload.get("question_type_label") or "",
                "stem": str(content.get("stem") or "")[:360],
                "has_reference_solution": bool(q_payload.get("has_reference_solution")),
                "reference_source_label": str(ref.get("source_label") or ""),
                "figure_count": len(content.get("figures") or []),
                "source_filename": str(q_payload.get("source_filename") or ""),
            }
        selected_payload = {
            **_board_summary_json(selected_board),
            "question": q_summary,
            "companion_state": dict(selected_board.companion_state)
            if isinstance(selected_board.companion_state, dict)
            else {},
        }
    boards_list = [
        {
            "id": str(b.pk),
            "title": b.title,
            "publication_id": str(b.publication_id) if b.publication_id else None,
            "question_number": b.publication.number if b.publication else None,
            "stroke_count": int(b.stroke_count or 0),
            "updated_at": b.updated_at.isoformat() if b.updated_at else "",
        }
        for b in recent_boards
    ]
    try:
        brains_meta, _ = companion_client.resolve_brains_context(include_keys=False)
        status_code, body = companion_client.request_json(
            "POST",
            "/v1/monitor/snapshot",
            {
                "board_id": board_id,
                "limit": limit,
                "boards": boards_list,
                "selected_board": selected_payload,
                "brains_meta": brains_meta,
            },
        )
        return JsonResponse(body, status=status_code)
    except companion_client.SidecarUnavailableError:
        return JsonResponse({"ok": False, "error": "not_found"}, status=404)


def companion_monitor_stream_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        upstream = companion_client.open_stream("GET", "/v1/monitor/stream", timeout=(5.0, 300.0))
    except companion_client.SidecarUnavailableError:
        return JsonResponse({"ok": False, "error": "not_found"}, status=404)
    if upstream.status_code != 200:
        status_code = int(upstream.status_code)
        upstream.close()
        return JsonResponse({"ok": False, "error": "not_found"}, status=status_code)

    def _proxy_stream() -> Iterator[str]:
        try:
            for ev_name, ev_data in companion_client.iter_sse_events(upstream):
                yield _format_sse(ev_name, ev_data)
        finally:
            upstream.close()

    request.META["HTTP_ACCEPT_ENCODING"] = ""
    resp = StreamingHttpResponse(_proxy_stream(), content_type="text/event-stream; charset=utf-8")
    resp["Cache-Control"] = "no-cache, no-transform"
    resp["X-Accel-Buffering"] = "no"
    return resp


def companion_monitor_snapshot_view(request: HttpRequest, filename: str) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        encoded = urllib.parse.quote(filename, safe="")
        status_code, raw, mime, cache = companion_client.request_bytes(f"/v1/monitor/snapshots/{encoded}")
        resp = HttpResponse(raw, status=status_code, content_type=mime)
        resp["Cache-Control"] = cache
        return resp
    except companion_client.SidecarUnavailableError:
        return JsonResponse({"ok": False, "error": "not_found"}, status=404)


@csrf_exempt
def companion_monitor_clear_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request, json_body=False)
    if rejected:
        return rejected
    try:
        status_code, body = companion_client.request_json("POST", "/v1/monitor/clear")
        return JsonResponse(body, status=status_code)
    except companion_client.SidecarUnavailableError:
        return JsonResponse({"ok": False, "error": "not_found"}, status=404)


def companion_asset_view(asset_name: str) -> Callable[[HttpRequest], HttpResponse]:
    """Serve proprietary companion frontend JS/monitor assets from Sidecar, with graceful open-source stubs."""

    def _view(request: HttpRequest) -> HttpResponse:
        if request.method != "GET":
            return HttpResponseNotAllowed(["GET"])
        # 局域网设备严禁触发闭源 Sidecar 拉起或代理任何伴学/监控脚本；仅对白板主页面依赖的两份脚本返回开源空桩。
        if getattr(request, "lan_device", None):
            if asset_name in {"whiteboard-companion.js", "whiteboard-stickers.js"}:
                stub = companion_client.unavailable_js_stub(asset_name)
                if stub is not None:
                    raw, mime = stub
                    resp = HttpResponse(raw, status=200, content_type=mime)
                    resp["Cache-Control"] = "no-store"
                    return resp
            return JsonResponse({"ok": False, "error": "该功能仅限本机使用"}, status=403)
        from . import plugins

        if not companion_client.has_test_override() and plugins.is_companion_enabled():
            plugins.ensure_companion_running(raise_on_fail=False)
        if companion_client.is_configured():
            try:
                encoded = urllib.parse.quote(asset_name, safe="/")
                status_code, raw, mime, _cache = companion_client.request_bytes(f"/v1/assets/{encoded}")
                if status_code == 200:
                    resp = HttpResponse(raw, status=200, content_type=mime)
                    resp["Cache-Control"] = "no-store"
                    return resp
                if status_code == 404:
                    stub = companion_client.unavailable_js_stub(asset_name)
                    if stub is None:
                        return JsonResponse({"ok": False, "error": "not_found"}, status=404)
            except companion_client.SidecarUnavailableError:
                pass
        stub = companion_client.unavailable_js_stub(asset_name)
        if stub is not None:
            raw, mime = stub
            resp = HttpResponse(raw, status=200, content_type=mime)
            resp["Cache-Control"] = "no-store"
            return resp
        return JsonResponse({"ok": False, "error": "not_found"}, status=404)

    return _view


_PRESET_AVATAR_RE = re.compile(r"^(?:lively|gentle|mentor|minimal)\.(?:webp|png)$")


def companion_avatar_asset_view(request: HttpRequest, asset: str) -> HttpResponse:
    """Proxy companion preset avatar assets from the Sidecar with strict filename validation."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    clean = str(asset or "").strip()
    if not _PRESET_AVATAR_RE.fullmatch(clean):
        return JsonResponse({"ok": False, "error": "not_found"}, status=404)
    if getattr(request, "lan_device", None):
        return JsonResponse({"ok": False, "error": "该功能仅限本机使用"}, status=403)
    from . import plugins

    if not companion_client.has_test_override() and plugins.is_companion_enabled():
        plugins.ensure_companion_running(raise_on_fail=False)
    if companion_client.is_configured():
        try:
            encoded = urllib.parse.quote(f"avatars/{clean}", safe="/")
            status_code, raw, mime, _cache = companion_client.request_bytes(f"/v1/assets/{encoded}")
            if status_code == 200:
                resp = HttpResponse(raw, status=200, content_type=mime)
                resp["Cache-Control"] = "public, max-age=31536000, immutable"
                return resp
        except companion_client.SidecarUnavailableError:
            pass
    return JsonResponse({"ok": False, "error": "not_found"}, status=404)


# ---------------------------------------------------------------------------
# Permanent Thinking Archive (P0) — open proxy to the local Companion Sidecar
# ---------------------------------------------------------------------------

_ARCHIVE_SNAPSHOT_REASONS = frozenset({"manual", "periodic", "leave", "placed", "key"})
_ARCHIVE_EVENT_KINDS = frozenset(
    {
        "board_open",
        "board_leave",
        "page_created",
        "stroke_add",
        "stroke_erase",
        "stroke_restore",
        "board_change",
        "undo",
        "redo",
        "tool_change",
        "note_created",
        "snapshot_requested",
        "user_message",
    }
)
_ARCHIVE_PAGE_SAVE_REASONS = frozenset({"manual", "periodic", "leave"})


def _archive_sidecar_failure(exc: Exception) -> JsonResponse:
    return JsonResponse(
        {"ok": False, "engine_installed": False, "error": str(exc) or "独立伴学引擎暂不可达"}, status=503
    )


def _archive_question_snapshot(publication: PublishedQuestion | None) -> dict[str, Any]:
    """A compact, solution-free question snapshot stored inside the learner's archive."""
    if publication is None:
        return {}
    content = publication.content if isinstance(publication.content, dict) else {}
    pub_hex = str(publication.pk).replace("-", "")
    tags: list[str] = []
    for raw in str(getattr(publication, "tags_text", "") or "").split("|"):
        tag = raw.strip()
        if tag and tag not in tags:
            tags.append(tag)
    snapshot: dict[str, Any] = {
        "short_id": f"Q-{pub_hex[:8]}",
        "number": publication.number,
        "display_name": publication.display_name or "",
        "source_filename": publication.source_filename or "",
        "question_type": publication.question_type or "other",
        "question_type_label": qtypes.label(publication.question_type or "other"),
    }
    page_value = content.get("page")
    if isinstance(page_value, (int, float, str)) and str(page_value).strip():
        snapshot["page"] = page_value
    if tags:
        snapshot["tags"] = tags
    note_text = str(getattr(publication, "note", "") or "").strip()
    if note_text:
        snapshot["note"] = note_text[:1000]
    clean_content: dict[str, Any] = {}
    if content.get("section"):
        clean_content["section"] = content.get("section")
    stem = content.get("stem")
    if not stem:
        stem = content.get("text") or ""
    clean_content["stem"] = str(stem or "")[:40000]
    options = content.get("options")
    if options:
        clean_content["options"] = options
    snapshot["content"] = clean_content
    return snapshot


def _archive_question_label(board: WhiteboardBoard) -> str:
    pub = board.publication
    if pub is not None and pub.number:
        return f"第 {pub.number} 题"
    return str(board.title or "自由白板").strip()[:200] or "自由白板"


def _archive_page_index(board: WhiteboardBoard) -> int:
    if not board.publication_id:
        return 1
    ids = list(
        WhiteboardBoard.objects.filter(publication_id=board.publication_id)
        .order_by("created_at", "id")
        .values_list("pk", flat=True)
    )
    try:
        return ids.index(board.pk) + 1
    except ValueError:
        return max(1, len(ids))


def _archive_context_for_board(board: WhiteboardBoard) -> dict[str, Any]:
    pub_id = str(board.publication_id) if board.publication_id else ""
    board_id = str(board.pk)
    question_key = f"pub:{pub_id.lower()}" if pub_id else f"free:{board_id.lower()}"
    return {
        "board_id": board_id,
        "publication_id": pub_id,
        "question_key": question_key,
        "title": str(board.title or "")[:200],
        "question_label": _archive_question_label(board),
        "page_index": _archive_page_index(board),
        "started_at": board.created_at.isoformat() if board.created_at else "",
        "updated_at": board.updated_at.isoformat() if board.updated_at else "",
        "question_snapshot": _archive_question_snapshot(board.publication),
        "source": "live",
    }


def _archive_sidecar_request(
    method: str, path: str, payload: dict[str, Any] | None = None, *, timeout: tuple[float, float] = (2.0, 20.0)
) -> tuple[int, dict[str, Any]]:
    status, data = companion_client.request_json(method.upper(), path, payload, timeout=timeout)
    # Older companion engines return a generic 404 for every unknown archive route.
    # Keep specific errors (e.g. a missing note) distinct from a missing API.
    if status == 404 and data.get("error") == "not_found":
        return 503, {
            "ok": False,
            "code": "archive_upgrade_required",
            "error": "当前伴学插件未提供档案接口。请在「插件 → 白板伴学助手」中检查更新，更新后点「重试」。请勿清理本机缓存。",
        }
    return status, data


def _archive_push_board_snapshot(
    board: WhiteboardBoard, reason: str = "key", label: str = "", *, meta: dict[str, Any] | None = None
) -> dict[str, Any] | None:
    """Send the already-saved board files to the Sidecar archive; failures never break saving."""
    try:
        scene_json = _read_scene_json(board)
        svg = _read_svg(board)
        preview_b64 = ""
        preview_path = _board_dir(board.pk) / "preview.png"
        if preview_path.is_file():
            raw_preview = preview_path.read_bytes()
            if 0 < len(raw_preview) <= 8 * 1024 * 1024:
                preview_b64 = base64.b64encode(raw_preview).decode("ascii")
        if not scene_json and not svg and not preview_b64:
            return None
        payload = {
            "board_id": str(board.pk),
            "context": _archive_context_for_board(board),
            "reason": reason if reason in _ARCHIVE_SNAPSHOT_REASONS else "key",
            "label": str(label or "")[:120],
            "scene_json": scene_json,
            "svg": svg or "",
            "preview_png_b64": preview_b64,
            "meta": meta or {},
        }
        status_code, body = _archive_sidecar_request("POST", "/v1/archive/snapshots", payload, timeout=(1.0, 30.0))
        if status_code == 200 and body.get("ok"):
            return body
    except (WhiteboardError, companion_client.SidecarUnavailableError, OSError):
        logger.debug("archive snapshot push skipped", exc_info=True)
    return None


def board_archive_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """GET: question-level permanent archive (all attempts/pages) centered on this board."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)
    try:
        if request.GET.get("replay") == "1":
            try:
                cursor = int(request.GET.get("cursor") or "0")
                end = int(request.GET.get("end") or "0")
                if not (0 <= cursor <= end < 2**63):
                    raise ValueError
            except ValueError:
                return JsonResponse({"ok": False, "error": "回放位置无效"}, status=400)
            status_code, body = _archive_sidecar_request(
                "POST",
                "/v1/archive/replay",
                {"board_id": str(board.pk), "cursor": cursor, "end": end},
                timeout=(2.0, 20.0),
            )
            response = JsonResponse(body, status=status_code, json_dumps_params={"ensure_ascii": False})
            response["Cache-Control"] = "private, no-store"
            return response
        raw_limit = request.GET.get("limit") or "300"
        status_code, body = _archive_sidecar_request(
            "POST",
            "/v1/archive/board",
            {"board_id": str(board.pk), "context": _archive_context_for_board(board), "limit": int(raw_limit)},
            timeout=(2.0, 20.0),
        )
        return JsonResponse(body, status=status_code)
    except ValueError:
        return JsonResponse({"ok": False, "error": "limit 必须是整数"}, status=400)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


@csrf_exempt
def board_archive_events_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """POST: ack-based incremental board event batch (idempotent by event_id)."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)
    try:
        payload = _json_body(request)
        events = payload.get("events")
        if not isinstance(events, list):
            raise WhiteboardError("events 必须是数组")
        if len(events) > MAX_ARCHIVE_EVENTS_PER_BATCH:
            raise WhiteboardError(f"单批事件不能超过 {MAX_ARCHIVE_EVENTS_PER_BATCH} 条", status=413)
        cleaned: list[dict[str, Any]] = []
        for raw in events:
            if not isinstance(raw, dict):
                continue
            kind = str(raw.get("kind") or "").strip().lower()
            if kind not in _ARCHIVE_EVENT_KINDS:
                raise WhiteboardError(f"不支持的事件类型：{kind or '空'}")
            cleaned.append(
                {
                    "event_id": str(raw.get("event_id") or "")[:160],
                    "kind": kind,
                    "at": raw.get("at"),
                    "seq": raw.get("seq"),
                    "actor": str(raw.get("actor") or "user")[:24],
                    "payload": raw.get("payload") if isinstance(raw.get("payload"), (dict, list)) else {},
                }
            )
        status_code, body = _archive_sidecar_request(
            "POST",
            "/v1/archive/events",
            {"board_id": str(board.pk), "context": _archive_context_for_board(board), "events": cleaned},
            timeout=(2.0, 20.0),
        )
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


@csrf_exempt
def board_archive_snapshot_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """POST: snapshot the board files currently saved on disk into the archive."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)
    try:
        payload = _json_body(request) if request.body else {}
        reason = str(payload.get("reason") or "manual").strip().lower()
        if reason not in _ARCHIVE_SNAPSHOT_REASONS:
            reason = "manual"
        label = str(payload.get("label") or "")[:120]
        context = _archive_context_for_board(board)
        scene_json = _read_scene_json(board)
        svg = _read_svg(board)
        preview_b64 = ""
        preview_path = _board_dir(board.pk) / "preview.png"
        if preview_path.is_file():
            raw_preview = preview_path.read_bytes()
            if 0 < len(raw_preview) <= 8 * 1024 * 1024:
                preview_b64 = base64.b64encode(raw_preview).decode("ascii")
        if not scene_json and not svg and not preview_b64:
            return JsonResponse({"ok": True, "stored": False, "skipped": True, "reason": "empty_board"})
        status_code, body = _archive_sidecar_request(
            "POST",
            "/v1/archive/snapshots",
            {
                "board_id": str(board.pk),
                "context": context,
                "reason": reason,
                "label": label,
                "scene_json": scene_json,
                "svg": svg or "",
                "preview_png_b64": preview_b64,
            },
            timeout=(2.0, 30.0),
        )
        body["snapshot_notice"] = (
            "已记录此刻板书"
            if body.get("stored")
            else ("与上一张相同，未重复保存" if body.get("duplicate") else "未保存")
        )
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


@csrf_exempt
def board_archive_note_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """POST: add a learner-authored note (inspiration / question / private thought)."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)
    try:
        payload = _json_body(request)
        kind = str(payload.get("kind") or "thought").strip().lower()
        if kind not in {"inspiration", "question", "private", "thought"}:
            kind = "thought"
        note = {
            "kind": kind,
            "text": str(payload.get("text") or ""),
            "private": bool(payload.get("private")) or kind == "private",
            "at": payload.get("at"),
        }
        # Stable IDs make explicit journal imports safe to retry after a lost response.
        if payload.get("journal_key") and note["private"]:
            import hashlib

            key = str(payload["journal_key"])[:128]
            digest = hashlib.sha256(f"{board.pk}|{key}|{note['text']}".encode()).hexdigest()
            note["note_id"] = "journal_" + digest
        status_code, body = _archive_sidecar_request(
            "POST",
            "/v1/archive/notes",
            {"board_id": str(board.pk), "context": _archive_context_for_board(board), "note": note},
            timeout=(2.0, 15.0),
        )
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


@csrf_exempt
def board_archive_note_item_view(request: HttpRequest, board_id: uuid.UUID, note_id: str) -> HttpResponse:
    """PATCH/PUT: edit a note; DELETE: remove it from the archive (whiteboard erasing is different)."""
    if request.method not in {"PATCH", "PUT", "DELETE"}:
        return HttpResponseNotAllowed(["PATCH", "PUT", "DELETE"])
    rejected = _guard(request, json_body=request.method != "DELETE")
    if rejected:
        return rejected
    get_object_or_404(WhiteboardBoard, pk=board_id)
    try:
        payload = _json_body(request) if request.body else {}
        payload = dict(payload)
        payload["board_id"] = str(board_id)
        method = "DELETE" if request.method == "DELETE" else "PATCH"
        status_code, body = _archive_sidecar_request(
            method, f"/v1/archive/notes/{urllib.parse.quote(note_id, safe='')}", payload, timeout=(2.0, 15.0)
        )
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


def archive_search_view(request: HttpRequest) -> HttpResponse:
    """GET: local full-text search across all questions (messages + notes)."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    q = str(request.GET.get("q") or "")[:100]
    raw_limit = request.GET.get("limit") or "50"
    board_id = str(request.GET.get("board_id") or "").strip()
    question_key = str(request.GET.get("question_key") or "").strip()
    try:
        limit = max(1, min(200, int(raw_limit)))
    except ValueError:
        limit = 50
    try:
        status_code, body = _archive_sidecar_request(
            "POST",
            "/v1/archive/search",
            {"q": q, "limit": limit, "board_id": board_id, "question_key": question_key},
            timeout=(2.0, 15.0),
        )
        return JsonResponse(body, status=status_code)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


def archive_status_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        status_code, body = _archive_sidecar_request("GET", "/v1/archive/status", None, timeout=(2.0, 10.0))
        return JsonResponse(body, status=status_code)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


def archive_backups_view(request: HttpRequest) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    try:
        status_code, body = _archive_sidecar_request("GET", "/v1/archive/backups", None, timeout=(2.0, 10.0))
        return JsonResponse(body, status=status_code)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


@csrf_exempt
def archive_backup_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        payload = _json_body(request) if request.body else {}
        status_code, body = _archive_sidecar_request(
            "POST", "/v1/archive/backup", {"label": str(payload.get("label") or "manual")}, timeout=(2.0, 30.0)
        )
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


@csrf_exempt
def archive_restore_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        payload = _json_body(request)
        status_code, body = _archive_sidecar_request(
            "POST",
            "/v1/archive/restore",
            {"name": str(payload.get("name") or ""), "confirm": payload.get("confirm")},
            timeout=(2.0, 60.0),
        )
        return JsonResponse(body, status=status_code)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


def archive_export_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """GET: download a self-contained Markdown + snapshots ZIP for this question's archive."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)
    pub_id = str(board.publication_id) if board.publication_id else ""
    question_key = f"pub:{pub_id.lower()}" if pub_id else f"free:{str(board.pk).lower()}"
    try:
        status_code, raw, content_type, _cache = companion_client.request_bytes(
            "/v1/archive/export?question_key="
            + urllib.parse.quote(question_key, safe="")
            + ("&include_private=1" if request.GET.get("include_private") == "1" else ""),
            timeout=(3.0, 60.0),
        )
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)
    if status_code != 200:
        try:
            error_body = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            error_body = {"ok": False, "error": f"导出失败（HTTP {status_code}）"}
        return JsonResponse(error_body, status=status_code)
    stamp = timezone.localtime(timezone.now()).strftime("%Y%m%d-%H%M%S")
    fallback_name = f"thinking-archive-{stamp}.zip"
    encoded_name = urllib.parse.quote(f"思考档案-{_archive_question_label(board)}-{stamp}.zip", safe="")
    resp = HttpResponse(raw, content_type=content_type or "application/zip")
    resp["Content-Disposition"] = f"attachment; filename=\"{fallback_name}\"; filename*=UTF-8''{encoded_name}"
    resp["Cache-Control"] = "no-store"
    return resp


def archive_snapshot_file_view(request: HttpRequest, snapshot_id: str, variant: str) -> HttpResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    if variant not in {"preview", "svg", "scene"} or not re.match(r"^[A-Za-z0-9_\-]{1,80}$", snapshot_id):
        return JsonResponse({"ok": False, "error": "not_found"}, status=404)
    try:
        status_code, raw, mime, _cache = companion_client.request_bytes(
            f"/v1/archive/snapshots/{urllib.parse.quote(snapshot_id, safe='')}/{variant}", timeout=(2.0, 20.0)
        )
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)
    if status_code != 200:
        return JsonResponse({"ok": False, "error": "未找到对应的板书快照"}, status=status_code)
    resp = HttpResponse(raw, content_type=mime)
    resp["Cache-Control"] = "private, max-age=3600"
    return resp


def migrate_whiteboards_to_archive(*, batch_size: int = 4) -> dict[str, Any]:
    """Import all existing whiteboards (scene, tips, short transcript) into the permanent archive."""
    boards = list(WhiteboardBoard.objects.select_related("publication").order_by("created_at", "id"))
    bundles: list[dict[str, Any]] = []
    for board in boards:
        context = _archive_context_for_board(board)
        scene_json = _read_scene_json(board)
        svg = _read_svg(board)
        preview_b64 = ""
        preview_path = _board_dir(board.pk) / "preview.png"
        if preview_path.is_file():
            raw_preview = preview_path.read_bytes()
            if 0 < len(raw_preview) <= 8 * 1024 * 1024:
                preview_b64 = base64.b64encode(raw_preview).decode("ascii")
        bundles.append(
            {
                "board_id": str(board.pk),
                "publication_id": str(board.publication_id) if board.publication_id else "",
                "question_key": context["question_key"],
                "title": board.title,
                "question_label": context["question_label"],
                "page_index": context["page_index"],
                "created_at": context["started_at"],
                "updated_at": context["updated_at"],
                "question_snapshot": context["question_snapshot"],
                "companion_state": dict(board.companion_state) if isinstance(board.companion_state, dict) else {},
                "scene_json": scene_json,
                "svg": svg or "",
                "preview_png_b64": preview_b64,
                "stroke_count": int(board.stroke_count or 0),
            }
        )
    totals: dict[str, int] = {}
    backups: list[str] = []
    step = max(1, int(batch_size))
    for start in range(0, len(bundles), step):
        batch = bundles[start : start + step]
        status_code, body = _archive_sidecar_request(
            "POST", "/v1/archive/migrate/legacy", {"boards": batch}, timeout=(5.0, 180.0)
        )
        if status_code != 200 or not body.get("ok"):
            raise WhiteboardError(str(body.get("error") or "历史记录迁入失败"), status=status_code or 500)
        for key, value in (body.get("totals") or {}).items():
            try:
                totals[key] = totals.get(key, 0) + int(value)
            except (TypeError, ValueError):
                continue
        pre_backup = str(body.get("pre_migrate_backup") or "")
        if pre_backup and pre_backup not in backups:
            backups.append(pre_backup)
    return {"ok": True, "boards": len(bundles), "totals": totals, "backups": backups}


@csrf_exempt
def archive_migrate_legacy_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        return JsonResponse(migrate_whiteboards_to_archive())
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except companion_client.SidecarUnavailableError as exc:
        return _archive_sidecar_failure(exc)


_FORMULA_OCR_PROMPT = (
    "请仅识别图片中的手写或印刷数学公式/方程，并只输出单行标准数学表达式或 LaTeX"
    "（例如 y = x^2 - 2x、y = \\sin(x)、y = \\frac{1}{x}、x^2 + y^2 = 9）。"
    "要求：不要输出任何解释、步骤、单位、序号、Markdown 代码块或 $ 定界符；"
    "若图中没有可识别的数学公式，请只输出空字符串。"
)


def _clean_recognized_formula(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S | re.I)
    text = re.sub(r"<think>.*\Z", "", text, flags=re.S | re.I).strip()
    if not text:
        return ""
    text = re.sub(r"^```(?:latex|tex|math|text)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"```\s*$", "", text, flags=re.IGNORECASE).strip()
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) > 1:
        math_line = next((line for line in lines if re.search(r"[=xy^\\]|sin|cos|tan|sqrt|frac", line, re.I)), "")
        text = math_line or lines[0]
    text = re.sub(r"^\$\$|\$\$$", "", text).strip()
    text = re.sub(r"^\$|\$$", "", text).strip()
    return text


def _saved_vision_keys(provider: str) -> list[str]:
    """按需从本机 DPAPI 凭据存储读取指定看图读题服务商的密钥池，绝不写入进程环境变量。"""
    from . import credential_settings

    try:
        values = credential_settings.store.load_credentials()
        accounts = credential_settings.store.credential_pool(values, provider)
        valid = [
            k.strip() for k in accounts if isinstance(k, str) and k.strip() and not any(c.isspace() for c in k.strip())
        ]
        if valid:
            return valid
    except (credential_settings.CredentialStoreError, credential_settings.CredentialValidationError, OSError):
        pass
    try:
        single = credential_settings.reveal_saved_key(provider, 0)
        if isinstance(single, str) and single.strip() and not any(c.isspace() for c in single.strip()):
            return [single.strip()]
    except (credential_settings.CredentialStoreError, credential_settings.CredentialValidationError, OSError):
        pass
    return []


def _configured_formula_vision_engines() -> list[Any]:
    """按主程序内置「看图读题」视觉模型优先级收集可用引擎列表（绝不依赖付费伴学插件）。"""
    from . import preferences, provider_catalog, readers

    try:
        configuration = preferences.load_configuration()
    except preferences.PreferenceError:
        configuration = None

    engines: list[Any] = []
    seen_providers: set[str] = set()

    if not readers.assistant_mode():
        primary = readers.primary_engine(configuration) if configuration is not None else readers.primary_engine()
        if primary is None:
            return []
        engines.append(primary)
        primary_provider = getattr(primary, "provider", None)
        if isinstance(primary_provider, str) and primary_provider:
            seen_providers.add(primary_provider)

    for provider in provider_catalog.PRIMARY_ORDER:
        if provider in seen_providers:
            continue
        if readers.configured(provider):
            engines.append(readers.Engine(provider, readers.provider_model(provider, configuration)))
            seen_providers.add(provider)
    return engines


def _call_vision_formula_ocr(engine: Any, prompt: str, image_data_url: str) -> str:
    """调用单个内置看图读题模型识别公式。

    桌面端 Web 进程（runserver）出于安全隔离不持有明文 API 环境变量，因此优先复用
    ``reader_test`` 同款机制按需解密本地 DPAPI 凭据并发起请求；源码开发模式（环境变量直传）
    及单元测试则平滑回退到 ``readers.chat``。
    """
    import requests

    from . import provider_catalog, reader_test, readers

    if isinstance(engine, readers.Engine) and engine.provider in reader_test.SERVICE_URLS:
        keys = _saved_vision_keys(engine.provider)
        if keys:
            messages = [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {"type": "image_url", "image_url": {"url": image_data_url}},
                    ],
                }
            ]
            # 与看图读题连接测试保持一致：给思考不可关闭的多模态模型留足 1024 tokens，避免思维链截断正文。
            url, payload, optional = readers._request(engine, messages, 1024)
            variants = [payload]
            if optional:
                variants.append({k: v for k, v in payload.items() if k not in optional})
            base_headers = {"Content-Type": "application/json", **provider_catalog.request_headers(url)}
            last_exc: Exception | None = None
            for key in keys:
                headers = {"Authorization": f"Bearer {key}", **base_headers}
                response = None
                try:
                    for index, body_payload in enumerate(variants):
                        response = requests.post(
                            url, json=body_payload, timeout=(10, 45), allow_redirects=False, headers=headers
                        )
                        if response.status_code == 400 and index < len(variants) - 1:
                            continue
                        break
                except requests.Timeout as exc:
                    last_exc = readers.ReaderUnavailable(f"{engine.vendor} 识图超时，请稍后重试")
                    last_exc.__cause__ = exc
                    continue
                except requests.RequestException as exc:
                    last_exc = readers.ReaderUnavailable(f"无法连接 {engine.vendor} 识图接口，请检查网络")
                    last_exc.__cause__ = exc
                    continue

                if response is None:
                    last_exc = readers.ReaderUnavailable(f"{engine.vendor} 未返回有效响应")
                    continue
                if response.status_code == 429:
                    last_exc = readers.ReaderQuotaExhausted(f"{engine.vendor} 请求过于频繁或额度不足，请稍后重试")
                    continue
                if response.status_code in (401, 403):
                    last_exc = readers.ReaderUnavailable(
                        f"{engine.vendor} 密钥无效或无权限，请在「偏好设置 → API 配置」核对"
                    )
                    continue
                if response.status_code >= 400:
                    last_exc = readers.ReaderError(f"{engine.vendor} 识图服务返回错误（HTTP {response.status_code}）")
                    continue
                try:
                    body = response.json()
                    text, _ = reader_test._extract_response_text(body)
                except (ValueError, KeyError, IndexError, TypeError) as exc:
                    last_exc = readers.ReaderError(f"{engine.vendor} 返回格式异常，请稍后重试")
                    last_exc.__cause__ = exc
                    continue
                return text

            if last_exc is not None:
                raise last_exc

    with readers.without_speculative_duplicates():
        return readers.chat(engine, prompt, [image_data_url], max_tokens=1024)


def recognize_formula_from_image(image_data_url: str) -> dict[str, Any]:
    """调用题有据内置已配置的看图读题视觉模型识别白板手写/框选公式（无需外部 Codex 桥接或付费伴学插件）。"""
    from . import imaging, readers

    raw = str(image_data_url or "").strip()
    match = _DATA_URL_PNG_RE.match(raw)
    if not match:
        raise WhiteboardError("请上传有效的 PNG/JPEG/WebP 公式图片", 400)
    try:
        img_bytes = base64.b64decode(re.sub(r"\s+", "", match.group(1)), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise WhiteboardError("公式图片 Base64 编码无效", 400) from exc
    if not img_bytes or len(img_bytes) > MAX_UPLOAD_BYTES:
        raise WhiteboardError("公式图片为空或超过 4 MiB 上限", 413)

    try:
        with Image.open(io.BytesIO(img_bytes)) as opened:
            opened.load()
            if opened.width * opened.height > MAX_PREVIEW_PIXELS:
                raise WhiteboardError("公式图片分辨率过大，请缩小选区后重试", 413)
            normalized = ImageOps.exif_transpose(opened)
            if normalized.mode in ("RGBA", "LA", "PA"):
                canvas = Image.new("RGB", normalized.size, (255, 255, 255))
                canvas.paste(normalized, mask=normalized.getchannel("A"))
                normalized = canvas
            elif normalized.mode != "RGB":
                normalized = normalized.convert("RGB")
            clean_data_url = imaging.jpeg_data_url(normalized, long_side=1400)
    except WhiteboardError:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise WhiteboardError("无法解码公式图片，请重新手写或框选", 400) from exc

    engines = _configured_formula_vision_engines()
    if not engines:
        raise WhiteboardError(
            "本机尚未配置可用的看图识字 API：请在「偏好设置 → API 配置」填写读题视觉模型密钥，或直接在下方键盘输入公式。",
            409,
        )

    last_quota_exc: Exception | None = None
    last_reader_exc: Exception | None = None
    for engine in engines:
        try:
            raw_reply = _call_vision_formula_ocr(engine, _FORMULA_OCR_PROMPT, clean_data_url)
            formula = _clean_recognized_formula(raw_reply)
            return {"ok": True, "formula": formula}
        except readers.ReaderQuotaExhausted as exc:
            last_quota_exc = exc
        except readers.ReaderError as exc:
            last_reader_exc = exc

    if last_quota_exc is not None and last_reader_exc is None:
        raise WhiteboardError(
            str(last_quota_exc) or "看图识字服务额度已用尽，可直接在下方键盘输入公式", 429
        ) from last_quota_exc
    err = last_reader_exc or last_quota_exc
    raise WhiteboardError(str(err) or "公式识别服务暂时不可用，可直接在下方键盘输入公式", 502) from err


@csrf_exempt
def recognize_formula_view(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        payload = _json_body(request)
        image_data_url = str(payload.get("image_data_url") or "")
        return JsonResponse(recognize_formula_from_image(image_data_url))
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
