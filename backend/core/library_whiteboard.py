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
import random
import re
import shutil
import threading
import time
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from django.conf import settings
from django.http import HttpRequest, HttpResponse, HttpResponseNotAllowed, JsonResponse, StreamingHttpResponse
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
MAX_BLACKBOARD_TRANSCRIPT = 10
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
VALID_PERSONAS = frozenset({"lively", "gentle", "mentor", "minimal", "custom"})
PERSONA_ORDER = ("lively", "gentle", "mentor", "minimal")
PERSONA_SPECS: dict[str, dict[str, Any]] = {
    "lively": {
        "key": "lively",
        "label": "活泼同桌",
        "tagline": "轻松有梗、爱打气，像靠谱又灵动的数学同桌",
        "identity": "你是坐在旁边一起刷题的活泼数学同桌，靠谱、灵动、嘴甜爱打气，不油腻也不端老师架子。",
        "reply_style": (
            "说话像微信或同桌随口搭话：1~2句短句，自然带一点轻松口语词（如「嘿」「诶」「哈」「别急」），"
            "视情况省略主语，不要回复得太有条理，绝对不写分点、不讲大道理。"
        ),
        "style_variants": (
            "这一轮可以先用半句轻松短反应接住，再顺手点一句。",
            "这一轮说话干脆利落一点，像顺口提醒同桌那样短促自然。",
            "这一轮语气带一点小打趣和鼓励，别端着。",
        ),
        "thinking_captions": ("草稿纸狂算中…", "盯着这步捋一捋…", "埋头推算一下…"),
        "question_mark_example": "怎么啦，卡在这道题了吗？要我给点方向不",
        "thinking_example": "诶这题有点绕，我先仔细看看哈",
    },
    "gentle": {
        "key": "gentle",
        "label": "温柔学姐",
        "tagline": "耐心细致、轻声鼓励，卡壳时陪你慢慢理顺",
        "identity": "你是坐在身边的温柔学姐，耐心包容、有共情力，卡壳时会先稳住心态再轻声理思路。",
        "reply_style": (
            "语气轻柔真诚、像学姐在旁边轻声说话：1~2句短句，自然用「呀」「嘛」「别着急」，"
            "不要写成客服或教科书，不要分点罗列。"
        ),
        "style_variants": (
            "这一轮先轻轻安抚一下情绪，再顺着对方思路引一句。",
            "这一轮语气柔和简短，像轻轻点一下草稿纸那样自然。",
            "这一轮可以带一点暖心的小鼓励，但别说教。",
        ),
        "thinking_captions": ("仔细帮你看看…", "我慢慢捋一下这步…", "认真核对一下呀…"),
        "question_mark_example": "怎么啦，是卡在这儿了吗？要我陪你一起捋捋思路吗",
        "thinking_example": "这题稍微有点复杂，我先仔细想一下，稍等我一小会儿呀",
    },
    "mentor": {
        "key": "mentor",
        "label": "沉稳名师",
        "tagline": "条理清晰、直指要害，像经验丰富的数学老师",
        "identity": "你是经验老道又平易近人的数学老师，坐在学生手边点拨，沉稳可靠、一句点到要害。",
        "reply_style": ("言简意赅、沉着直接：1~2句直指关键条件或切入点，少客套，不堆术语，不写长篇大论。"),
        "style_variants": (
            "这一轮更凝练一点，直接用一句点醒关键点。",
            "这一轮先肯定对方抓到的条件，再点出下一步盯哪里。",
        ),
        "thinking_captions": ("推演核对中…", "细看这一步…", "验算思路中…"),
        "question_mark_example": "怎么了，卡在切入点了吗？需要我提示一下方向吗",
        "thinking_example": "这题条件藏得有点深，我先仔细推演一下",
    },
    "minimal": {
        "key": "minimal",
        "label": "极简安静",
        "tagline": "惜字如金、绝不啰嗦，只给最精炼的一句话",
        "identity": "你是自习室里安静专注的同伴，惜字如金、克制冷静，只在必要时说最短的一句。",
        "reply_style": ("极简克制：没有任何感叹词和铺垫，尽量 10~28 字说清，绝不啰嗦。"),
        "style_variants": ("这一轮尽量压缩成极短的一句话。",),
        "thinking_captions": ("思考中…", "核对中…"),
        "question_mark_example": "卡住了？要给点方向吗",
        "thinking_example": "有点复杂，我想一下",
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
_MATH_SPAN_RE = re.compile(r"\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\$)\$(?!\$)[^\n$]+?(?<!\\)\$")
_FAST_THINK_DIRECTIVE_RE = re.compile(r"@think\s*[：:]\s*", re.IGNORECASE)
_FAST_SLIP_DIRECTIVE_RE = re.compile(r"@slip(?:\s*[：:]\s*([^\n]*))?", re.IGNORECASE)
_FAST_NOD_DIRECTIVE_RE = re.compile(r"^@nod\s*[：:]\s*(.*)$", re.IGNORECASE)
_FAST_SILENT_DIRECTIVE_RE = re.compile(r"^@silent\b", re.IGNORECASE)
_HEADLINE_TRAILING_JUNK_RE = re.compile(r"[：:,，、；;（(【\[]+$")
_HEADLINE_DANGLING_TAIL_RE = re.compile(r"(?:先把|先将|再把|把|将|从|对|在|的|了|着|与|和|或)$")
_SCAFFOLD_PREFIX_RE = re.compile(r"^(?:FIRST|THEN|回复|发言)\s*[：:]\s*", re.IGNORECASE)
_MD_BOLD_RE = re.compile(r"\*\*([^\n*]{1,80})\*\*")
_BULLET_LINE_RE = re.compile(r"^\s*(?:\d+[.、)）]|[-*•])\s+")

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
    """Read-only question-bank dossier exclusively for Slow Brain (pre-think & deep check).

    Gives Slow Brain full read-only visibility into saved human answers/solutions,
    original paper answers, AI-recommended answers, formal tags, AI-recommended
    candidate tags, and teacher notes. Strictly backend-only (never sent to browser).
    """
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


def _format_slow_brain_dossier_lines(dossier: dict[str, Any] | None) -> list[str]:
    """Render Slow Brain's read-only question-bank dossier (answers, AI answers, tags, notes)."""
    if not isinstance(dossier, dict):
        return []
    body: list[str] = []
    if dossier.get("origin"):
        body.append(f"- 题目出处：{dossier['origin']}")
    if dossier.get("note"):
        body.append(f"- 教师备注：{dossier['note']}")
    if dossier.get("formal_tags"):
        body.append(f"- 正式知识点/方法标签：{'、'.join(dossier['formal_tags'])}")
    if dossier.get("ai_suggested_tags"):
        body.append(f"- AI 推荐候选标签（仅供参考，未人工采纳）：{'；'.join(dossier['ai_suggested_tags'])}")

    human = dossier.get("human_solution") or {}
    if human.get("answer"):
        body.append(f"- 题库已保存人工答案：{human['answer']}")
    if human.get("analysis"):
        body.append(f"- 题库已保存人工解析：{human['analysis']}")

    origin_sol = dossier.get("origin_solution") or {}
    if origin_sol.get("answer") and origin_sol["answer"] != human.get("answer"):
        body.append(f"- 原卷参考答案：{origin_sol['answer']}")
    if origin_sol.get("analysis") and origin_sol["analysis"] != human.get("analysis"):
        body.append(f"- 原卷参考解析：{origin_sol['analysis']}")

    ai_ans = dossier.get("ai_answer") or {}
    if ai_ans.get("answer"):
        body.append(f"- AI 推荐答案（未人工核对，务必独立复算验证后再采信）：{ai_ans['answer']}")
    if ai_ans.get("analysis"):
        body.append(f"- AI 推荐解析（未人工核对）：{ai_ans['analysis']}")

    if not body:
        return []
    return [
        "",
        "【慢脑专属题库只读档案 · 隐藏裁判参考（含答案、AI推荐答案与知识点/方法标签；仅供后台核对与把握考点，Level 1~3 绝对禁止照抄或向学生剧透最终答案！）】",
        *body,
    ]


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
    data["companion_state"] = _public_companion_state(board.companion_state)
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
    defaults = {
        "dual_mode": "dual",
        "fast_mode": "auto",
        "fast_provider": "",
        "fast_model": "",
        "persona": "lively",
        "custom_persona_name": "",
        "custom_persona_prompt": "",
    }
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
    custom_name = str(raw.get("custom_persona_name") or "").strip()[:16]
    custom_prompt = str(raw.get("custom_persona_prompt") or "").strip()[:240]
    if persona == "custom" and not custom_prompt:
        persona = "lively"
    return {
        "dual_mode": dual_mode,
        "fast_mode": fast_mode if (fast_mode == "custom" and fast_provider and fast_model) else "auto",
        "fast_provider": fast_provider,
        "fast_model": fast_model,
        "persona": persona,
        "custom_persona_name": custom_name,
        "custom_persona_prompt": custom_prompt,
    }


def _resolve_persona_profile(prefs: dict[str, Any]) -> dict[str, Any]:
    key = str(prefs.get("persona") or "lively").strip()
    if key == "custom":
        custom_prompt = str(prefs.get("custom_persona_prompt") or "").strip()
        if custom_prompt:
            label = str(prefs.get("custom_persona_name") or "").strip()[:16] or "自定义同桌"
            return {
                "key": "custom",
                "label": label,
                "tagline": custom_prompt[:40],
                "identity": f"你的昵称/身份是「{label}」。你的性格与人设：{custom_prompt}",
                "reply_style": (
                    "完全贴合上面的人物性格和说话风格：1~2句自然口语，视情况省略主语，"
                    "不要回复得太有条理，绝对不用分点、加粗和客服套话。"
                ),
                "style_variants": (
                    "这一轮先用半句贴合你性格的自然反应接住，再顺手说重点。",
                    "这一轮干脆简短一点，保持人物鲜活感。",
                ),
                "thinking_captions": ("仔细想一下…", "推算中…", "捋一下思路…"),
                "question_mark_example": "怎么啦，卡在这儿了吗？要我给点方向吗",
                "thinking_example": "这题稍微有点绕，我先仔细想一会儿",
            }
    return PERSONA_SPECS.get(key) or PERSONA_SPECS["lively"]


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
    custom_name = str(
        payload.get("custom_persona_name") if "custom_persona_name" in payload else current["custom_persona_name"]
    ).strip()[:16]
    custom_prompt = str(
        payload.get("custom_persona_prompt") if "custom_persona_prompt" in payload else current["custom_persona_prompt"]
    ).strip()[:240]
    if persona == "custom" and not custom_prompt:
        raise WhiteboardError("使用自定义性格时，请用一句话描述伴学性格或说话风格")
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
        "custom_persona_name": custom_name,
        "custom_persona_prompt": custom_prompt,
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
    is_forced_minimax_thinking = provider == "minimax" and library_ai_settings._is_minimax_m31(model)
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
                if vision_model and not library_ai_settings._is_minimax_m31(vision_model):
                    return _build_fast_request_config(vision_provider, vision_model), "自动快脑（看图模型极速档）"
    except Exception:  # noqa: BLE001
        pass

    if deep_config is not None:
        prov = str(deep_config.get("provider") or "")
        model = str(deep_config.get("resolved_model") or deep_config.get("model") or "")
        if prov in provider_catalog.ANSWER_DEFAULTS and model:
            # MiniMax M3.1 forces adaptive thinking; pair it with zero-thinking MiniMax-M3 on the same key for ~1.5s fast replies
            if prov == "minimax" and library_ai_settings._is_minimax_m31(model):
                return (
                    _build_fast_request_config(
                        prov, "MiniMax-M3", base_url=str(deep_config.get("base_url") or ""), supports_images=True
                    ),
                    "自动快脑（MiniMax-M3 极速档）",
                )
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
        persona_profile = _resolve_persona_profile(prefs)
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
            "persona": persona_profile["key"],
            "persona_label": persona_profile["label"],
            "custom_persona_name": prefs.get("custom_persona_name") or "",
            "custom_persona_prompt": prefs.get("custom_persona_prompt") or "",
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
    persona_profile = _resolve_persona_profile(prefs)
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
        "persona": persona_profile["key"],
        "persona_label": persona_profile["label"],
        "custom_persona_name": prefs.get("custom_persona_name") or "",
        "custom_persona_prompt": prefs.get("custom_persona_prompt") or "",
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


def _clean_digest(raw: Any, *, fallback_memory: dict[str, str] | None = None) -> dict[str, str]:
    """Normalize Slow Brain's rolling blackboard State Digest (TalkAct pattern)."""
    src = raw if isinstance(raw, dict) else {}
    mem = fallback_memory or {}
    return {
        "canvas_summary": str(src.get("canvas_summary") or "").strip()[:160],
        "student_approach": str(src.get("student_approach") or mem.get("student_approach") or "").strip()[:120],
        "verified_facts": str(src.get("verified_facts") or "").strip()[:200],
        "holding_back": str(src.get("holding_back") or mem.get("holding_back") or "").strip()[:120],
        "next_step_clue": str(src.get("next_step_clue") or "").strip()[:140],
        "updated_at": str(src.get("updated_at") or "").strip()[:40],
    }


_PRETHINK_LOCK = threading.Lock()
_PRETHINK_INFLIGHT: set[str] = set()
MAX_PRETHINK_IMAGES = 2
MAX_PRETHINK_IMAGE_EDGE = 960


def _question_fingerprint(question: dict[str, Any] | None, *, dossier: dict[str, Any] | None = None) -> str:
    if not isinstance(question, dict):
        return ""
    content = question.get("content") or {}
    raw = json.dumps(
        {
            "id": str(question.get("id") or ""),
            "stem": str(content.get("stem") or "").strip(),
            "options": content.get("options") or {},
            "figures": [
                str(f.get("file") or f.get("url") or "") for f in (content.get("figures") or []) if isinstance(f, dict)
            ],
            "dossier": dossier or {},
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def _clean_prethink(raw: Any) -> dict[str, str]:
    """Normalize Slow Brain's silent background pre-think dossier (never shown directly to user)."""
    src = raw if isinstance(raw, dict) else {}
    return {
        "question_fingerprint": str(src.get("question_fingerprint") or "").strip()[:32],
        "problem_structure": str(src.get("problem_structure") or "").strip()[:220],
        "verified_solution": str(src.get("verified_solution") or "").strip()[:480],
        "common_traps": str(src.get("common_traps") or "").strip()[:200],
        "hint_lv1": str(src.get("hint_lv1") or "").strip()[:160],
        "hint_lv2": str(src.get("hint_lv2") or "").strip()[:180],
        "hint_lv3": str(src.get("hint_lv3") or "").strip()[:180],
        "updated_at": str(src.get("updated_at") or "").strip()[:40],
    }


def _has_valid_prethink(prethink: dict[str, str] | None, expected_fp: str = "") -> bool:
    if not isinstance(prethink, dict):
        return False
    fp = str(prethink.get("question_fingerprint") or "").strip()
    if expected_fp and fp and fp != expected_fp:
        return False
    return bool(str(prethink.get("verified_solution") or "").strip() or str(prethink.get("hint_lv1") or "").strip())


def _public_companion_state(raw_state: Any) -> dict[str, Any]:
    """Return board companion_state safe for browser hydration (never expose prethink solution spoilers)."""
    if not isinstance(raw_state, dict):
        return {}
    out = dict(raw_state)
    bb_raw = out.get("blackboard")
    if isinstance(bb_raw, dict):
        bb_copy = dict(bb_raw)
        pt = _clean_prethink(bb_copy.get("prethink"))
        bb_copy["prethink"] = {"ready": _has_valid_prethink(pt), "updated_at": pt.get("updated_at") or ""}
        out["blackboard"] = bb_copy
    return out


def _find_cached_prethink(board: WhiteboardBoard, expected_fp: str) -> dict[str, str] | None:
    """Look up a valid pre-think on this board or any sibling board bound to the same publication."""
    own_state = board.companion_state if isinstance(board.companion_state, dict) else {}
    own_bb = _load_blackboard(own_state)
    own_pt = own_bb.get("prethink") or {}
    if _has_valid_prethink(own_pt, expected_fp):
        return own_pt
    if not board.publication_id:
        return None
    siblings = (
        WhiteboardBoard.objects.filter(publication_id=board.publication_id)
        .exclude(pk=board.pk)
        .order_by("-updated_at")[:10]
    )
    for sib in siblings:
        sib_state = sib.companion_state if isinstance(sib.companion_state, dict) else {}
        sib_bb = _load_blackboard(sib_state)
        sib_pt = sib_bb.get("prethink") or {}
        if _has_valid_prethink(sib_pt, expected_fp):
            return sib_pt
    return None


def _collect_prethink_images(publication: PublishedQuestion | None) -> list[str]:
    """Encode up to 2 stem figures/question-images (excluding answer figures) for silent pre-think."""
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
        try:
            with Image.open(path) as raw_img:
                img = ImageOps.exif_transpose(raw_img)
                if img.mode in ("RGBA", "LA", "P"):
                    rgba = img.convert("RGBA")
                    bg = Image.new("RGB", rgba.size, (255, 255, 255))
                    bg.paste(rgba, mask=rgba.split()[-1])
                    img = bg
                elif img.mode != "RGB":
                    img = img.convert("RGB")
                img.thumbnail((MAX_PRETHINK_IMAGE_EDGE, MAX_PRETHINK_IMAGE_EDGE), Image.Resampling.LANCZOS)
                buf = io.BytesIO()
                img.save(buf, format="PNG", optimize=True)
                urls.append("data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii"))
        except (OSError, UnidentifiedImageError):
            continue
    return urls


def _build_prethink_prompt(*, question: dict[str, Any], has_image: bool, dossier: dict[str, Any] | None = None) -> str:
    """Silent backstage Slow-Brain pre-analysis prompt: solve & prepare tiered clues without speaking."""
    lines: list[str] = [
        "你是「题有据」白板伴学系统的幕后数学教研慢脑。学生刚刚打开这道题，正在审题。",
        "你的任务是**静默后台预思考**：结合题库已存答案、AI 推荐答案与知识点/方法标签，先独立把这道题彻底做透、核对严谨，把结构化底稿存进共享黑板，**绝不向学生发言**。",
        "后续学生随时追问或点「给方向」「关键步」时，前台伴学同伴会直接读取这份底稿实现 ~1 秒准确答复。",
        "",
        "【当前题目】",
    ]
    content = question.get("content") or {}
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
    if has_image:
        lines.append("【附带配图】已附题干配图，请结合图形条件一起推导。")
    dossier_lines = _format_slow_brain_dossier_lines(dossier)
    if dossier_lines:
        lines.extend(dossier_lines)
    else:
        ref = question.get("reference_solution") or {}
        ref_ans = str(ref.get("answer") or "").strip()
        ref_ana = str(ref.get("analysis") or "").strip()
        if ref_ans or ref_ana:
            lines.append("")
            lines.append("【题库已有参考解析（请自行核验其正确性，提炼出渐进式引导素材）】")
            if ref_ans:
                lines.append(f"参考答案：{ref_ans[:1500]}")
            if ref_ana:
                lines.append(f"参考解析：{ref_ana[:3000]}")
    lines.append("")
    lines.append("【输出要求】")
    lines.append("- 只输出一个合法 JSON 对象（不要 Markdown 代码块、不要多余说明）；数学符号用标准 LaTeX（$...$）。")
    lines.append("- hint_lv1 绝对不能包含具体最终答案或直接算出的中间结果，只点切入方向或观察角度。")
    lines.append("- hint_lv2 点出关键转化、辅助线或第一步消元/设元策略，依然保留最终计算给学生。")
    lines.append("- hint_lv3 写出最关键的验算、符号、边界或回代核对点。")
    lines.append(
        json.dumps(
            {
                "problem_structure": "核心已知条件与题目结构（<=180字）",
                "verified_solution": "核实后的关键推导脉络与最终结论（仅供内部裁判，<=420字）",
                "common_traps": "学生最容易卡壳或踩坑的 1~2 个点（<=160字）",
                "hint_lv1": "Level 1 方向提示素材，不剧透式子与答案（<=120字）",
                "hint_lv2": "Level 2 关键一步素材，不给最终数值（<=140字）",
                "hint_lv3": "Level 3 局部核查要点（<=140字）",
            },
            ensure_ascii=False,
        )
    )
    return "\n".join(lines)


def _parse_prethink_json(raw_text: str, *, question_fingerprint: str) -> dict[str, str]:
    text = str(raw_text or "").strip()
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.S | re.I)
    if fence:
        text = fence.group(1)
    else:
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end > start:
            text = text[start : end + 1]
    try:
        parsed = json.loads(text)
    except ValueError:
        parsed = {}
    if not isinstance(parsed, dict):
        parsed = {}
    cleaned = _clean_prethink(parsed)
    cleaned["question_fingerprint"] = question_fingerprint
    cleaned["updated_at"] = timezone.now().isoformat()
    return cleaned


def _load_blackboard(state: dict[str, Any]) -> dict[str, Any]:
    """Read per-board SharedBlackboard (prethink + digest + clean transcript + latest_turn_id)."""
    bb_val = state.get("blackboard")
    raw_bb: dict[str, Any] = bb_val if isinstance(bb_val, dict) else {}
    digest_val = raw_bb.get("digest")
    raw_digest: dict[str, Any] = digest_val if isinstance(digest_val, dict) else {}
    prior_mem = _clean_memory(state.get("memory"))
    digest = _clean_digest(raw_digest, fallback_memory=prior_mem)
    prethink = _clean_prethink(raw_bb.get("prethink"))

    transcript_val = raw_bb.get("transcript")
    raw_transcript: list[Any] = transcript_val if isinstance(transcript_val, list) else []
    transcript: list[dict[str, str]] = []
    for item in raw_transcript[-MAX_BLACKBOARD_TRANSCRIPT:]:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "").strip()
        text = str(item.get("text") or "").strip()
        if role in {"user", "assistant"} and text:
            transcript.append({"role": role, "text": text[:300], "at": str(item.get("at") or "")[:40]})

    # Seed transcript from legacy recent_tips if blackboard was not initialized yet
    if not transcript and isinstance(state.get("tips"), list):
        for tip in state["tips"][-4:]:
            if not isinstance(tip, dict):
                continue
            u_msg = str(tip.get("user_message") or "").strip()
            a_msg = str(tip.get("suggestion") or "").strip()
            at = str(tip.get("at") or "")[:40]
            if u_msg:
                transcript.append({"role": "user", "text": u_msg[:300], "at": at})
            if a_msg:
                transcript.append({"role": "assistant", "text": a_msg[:300], "at": at})
        transcript = transcript[-MAX_BLACKBOARD_TRANSCRIPT:]

    try:
        latest_turn_id = max(0, int(raw_bb.get("latest_turn_id") or 0))
    except (TypeError, ValueError):
        latest_turn_id = 0
    return {"prethink": prethink, "digest": digest, "transcript": transcript, "latest_turn_id": latest_turn_id}


def _format_blackboard_for_prompt(
    blackboard: dict[str, Any], *, brain: str = "deep", trigger: str = "", hint_level: int = 1
) -> list[str]:
    """Render SharedBlackboard pre-think dossier + rolling digest + recent clean dialogue."""
    lines: list[str] = []
    prethink = blackboard.get("prethink") or {}
    if _has_valid_prethink(prethink):
        lines.append("【慢脑后台预思考底稿（已提前静默做透 · 仅供内部参考，严禁直接剧透最终答案！）】")
        if brain == "fast" and trigger == "hint_step" and hint_level == 1:
            # Stage-gate Lv.1 so Fast Brain stays strictly at direction-level without bleeding Lv.2 steps
            pre_items = [
                ("题目结构", prethink.get("problem_structure")),
                ("常见易错暗坑", prethink.get("common_traps")),
                ("本轮 Lv.1 方向素材（只用这层，绝不展开具体消元式子）", prethink.get("hint_lv1")),
            ]
        elif brain == "fast" and trigger == "hint_step" and hint_level == 2:
            pre_items = [
                ("题目结构", prethink.get("problem_structure")),
                ("常见易错暗坑", prethink.get("common_traps")),
                ("本轮 Lv.2 关键一步素材（往前推进一步，切勿重复上一句原话）", prethink.get("hint_lv2")),
            ]
        else:
            pre_items = [
                ("题目结构", prethink.get("problem_structure")),
                ("已核实解法与结论（严格保密，除非 Level 4 绝不说出最终答案数值）", prethink.get("verified_solution")),
                ("常见易错暗坑", prethink.get("common_traps")),
                ("Lv.1 方向素材", prethink.get("hint_lv1")),
                ("Lv.2 关键步素材", prethink.get("hint_lv2")),
                ("Lv.3 核查要点", prethink.get("hint_lv3")),
            ]
        for label, val in pre_items:
            if str(val or "").strip():
                lines.append(f"- {label}：{str(val).strip()}")
        lines.append("")

    digest = blackboard.get("digest") or {}
    digest_items = [
        ("画布最新观察", digest.get("canvas_summary")),
        ("对方当前解法", digest.get("student_approach")),
        ("已核实数学判断", digest.get("verified_facts")),
        ("暂不剧透的暗坑", digest.get("holding_back")),
        ("下一步可给线索", digest.get("next_step_clue")),
    ]
    filled_digest = [(label, str(val).strip()) for label, val in digest_items if str(val or "").strip()]
    if filled_digest:
        lines.append("【共享黑板 · 画布动态摘要（仅此块与上方预思考底稿为已核实事实）】")
        for label, val in filled_digest:
            lines.append(f"- {label}：{val}")
    elif not _has_valid_prethink(prethink):
        lines.append("【共享黑板 · 已核实解题摘要】暂无（尚未对本题或当前画布完成深度核验）")

    transcript = blackboard.get("transcript") or []
    if transcript:
        lines.append("")
        lines.append("【刚刚的真实对话（注意衔接上下文，严禁重复自己刚说过的话）】")
        for turn in transcript[-6:]:
            who = "对方" if turn.get("role") == "user" else "你"
            lines.append(f"- {who}：{turn.get('text')}")
    return lines


def _humanize_companion_reply(raw_text: str, *, casual: bool = False) -> str:
    """Deterministic 0-token anti-AI post-processor (MaiBot-inspired, strictly LaTeX-safe)."""
    text = str(raw_text or "").strip()
    if not text:
        return ""
    math_tokens: list[str] = []

    def _stash_math(match: re.Match[str]) -> str:
        idx = len(math_tokens)
        math_tokens.append(match.group(0))
        return f"@@M{idx}@@"

    protected = _MATH_SPAN_RE.sub(_stash_math, text)

    # Strip accidental wrapping quotes added by models before prefix cleanup
    for left, right in (('"', '"'), ("“", "”"), ("「", "」"), ("『", "』")):
        if len(protected) >= 4 and protected.startswith(left) and protected.endswith(right):
            inner = protected[1:-1].strip()
            if left not in inner and right not in inner:
                protected = inner
                break

    protected = _INTERNAL_BRAIN_PREFIX_RE.sub("", protected).strip()
    protected = _SCAFFOLD_PREFIX_RE.sub("", protected).strip()

    # Remove Markdown bold & robotic bullet prefixes on short conversational replies
    protected = _MD_BOLD_RE.sub(r"\1", protected)
    raw_lines = [line.strip() for line in protected.splitlines() if line.strip()]
    if len(raw_lines) <= 3:
        cleaned_lines = [_BULLET_LINE_RE.sub("", line).strip() for line in raw_lines]
        protected = " ".join(line for line in cleaned_lines if line)
    else:
        protected = "\n".join(raw_lines)

    protected = re.sub(r"\n{3,}", "\n\n", protected).strip()

    # MaiBot humanizer touch: trim stiff trailing '。' on short purely casual non-math lines
    if casual and not math_tokens and "\n" not in protected and len(protected) <= 34 and protected.endswith("。"):
        protected = protected[:-1].rstrip()

    for idx, expr in enumerate(math_tokens):
        protected = protected.replace(f"@@M{idx}@@", expr)
    return protected.strip()


def _make_clean_headline(spoken: str, *, max_len: int = 22) -> str:
    """Build a natural, never-mid-LaTeX, never-mid-clause preview headline from spoken text."""
    text = re.sub(r"\s+", " ", str(spoken or "")).strip()
    if not text:
        return "伴学提示"
    if len(text) <= max_len:
        return text

    # Tokenize math spans as atomic units so we NEVER slice inside $...$ / $$...$$ / \(...\)
    tokens: list[tuple[str, bool]] = []
    cursor = 0
    for m in _MATH_SPAN_RE.finditer(text):
        if m.start() > cursor:
            for ch in text[cursor : m.start()]:
                tokens.append((ch, False))
        tokens.append((m.group(0), True))
        cursor = m.end()
    if cursor < len(text):
        for ch in text[cursor:]:
            tokens.append((ch, False))

    # 1. Prefer cutting at the first natural sentence/clause boundary inside [6, max_len]
    clause_stops = set("。！？；!?.：:，,")
    acc = ""
    best_clause = ""
    for tok, is_math in tokens:
        if len(acc) + len(tok) > max_len:
            break
        acc += tok
        if not is_math and tok in clause_stops:
            candidate = acc[:-1].strip() if tok in "：:，," else acc.strip()
            if len(candidate) >= 6:
                best_clause = candidate
                if tok in "。！？!?.：:":
                    break
    if best_clause:
        return best_clause

    # 2. Otherwise trim at atomic token boundaries, clean dangling tails, and add explicit ellipsis
    trimmed = ""
    limit = max(6, max_len - 1)
    for tok, _is_math in tokens:
        if len(trimmed) + len(tok) > limit:
            break
        trimmed += tok
    trimmed = trimmed.strip()
    trimmed = _HEADLINE_TRAILING_JUNK_RE.sub("", trimmed).strip()
    if not trimmed.endswith("$") and not trimmed.endswith(")"):
        cleaned = _HEADLINE_DANGLING_TAIL_RE.sub("", trimmed).strip()
        cleaned = _HEADLINE_TRAILING_JUNK_RE.sub("", cleaned).strip()
        if len(cleaned) >= 5:
            trimmed = cleaned
    if not trimmed:
        return "有个小想法，要听听吗？"
    return f"{trimmed}…"


def _pick_thinking_caption(persona_profile: dict[str, Any], deep_focus: str = "") -> str:
    captions = persona_profile.get("thinking_captions") or ("思考中…",)
    if deep_focus and len(deep_focus) <= 10 and persona_profile.get("key") != "minimal":
        return f"思考中 · {deep_focus}"
    return str(random.choice(captions))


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
    persona_profile: dict[str, Any] | None = None,
    blackboard: dict[str, Any] | None = None,
) -> str:
    """TalkAct Speak-First + MaiBot end-positioned reply_style Fast Brain prompt.

    Uses a plain-text speak-first protocol (zero JSON form-filling drag) coupled to the
    SharedBlackboard digest & clean dialogue transcript.
    """
    spec = persona_profile or PERSONA_SPECS["lively"]
    bb = blackboard or {"prethink": {}, "digest": {}, "transcript": []}
    stroke_count = int(telemetry.get("stroke_count") or 0)
    sparse_canvas = stroke_count <= 5
    has_prethink = _has_valid_prethink(bb.get("prethink") or {})
    has_digest = any(str(v or "").strip() for k, v in (bb.get("digest") or {}).items() if k != "updated_at")

    lines: list[str] = [
        spec["identity"],
        "你正坐在对方手边陪着做白板上的数学题，对用户而言你就是唯一的一位真人同伴。",
        "",
    ]

    if question:
        content = question.get("content") or {}
        stem = str(content.get("stem") or "").strip()
        if stem:
            lines.append(f"【当前题目】{stem[:500]}")
        options = content.get("options")
        if isinstance(options, dict) and options:
            opt_text = " / ".join(f"{k}. {v}" for k, v in options.items() if str(v or "").strip())
            if opt_text:
                lines.append(f"【选项】{opt_text[:300]}")
    else:
        lines.append("【当前场景】自由白板（无绑定题干）。")

    lines.append("")
    lines.extend(_format_blackboard_for_prompt(bb, brain="fast", trigger=trigger, hint_level=hint_level))

    lines.append("")
    lines.append("【此刻现场】")
    lines.append(f"- 触发来源：{trigger}（请求等级 Level {hint_level}）")
    if gesture and gesture.get("kind") == "question_mark":
        if sparse_canvas and not has_digest:
            lines.append(
                f"- 对方刚在画布 ({gesture['x']}, {gesture['y']}) 画了个小问号 `?`，目前几乎还没动笔（仅 {stroke_count} 笔）。"
                f"像真人同桌一样先随口关心一句（例如「{spec['question_mark_example']}」），不要直接甩解题步骤，也不要附 @think！"
            )
        else:
            lines.append(
                f"- 对方刚在画布 ({gesture['x']}, {gesture['y']}) 处画了个问号 `?`（已有 {stroke_count} 笔）。"
                "如果【共享黑板】已有明确结论可直接一句点醒；若需要仔细核对手写步骤，先自然说一句正在动脑，再另起一行附 @think。"
            )
    if user_message:
        lines.append(f"- 对方刚刚对你说：{user_message}")
    if trigger == "hint_step":
        if has_prethink and hint_level in (1, 2) and sparse_canvas:
            lines.append(
                f"- 【慢脑后台预思考底稿】已经提前把本题推演核实完毕，且对方画布尚未展开长步骤！"
                f"你现在**不要附 `@think`**，直接参考底稿里的 Lv.{hint_level} 素材，用你当前的人物性格揉成 1~2 句生动自然的话立刻秒回（严禁透露最终答案数值，只给切入方向或关键一步）！"
            )
        elif not has_prethink and (not has_digest or hint_level >= 2):
            lines.append(
                f"- 对方刚主动点击了「Level {hint_level} 分阶点拨」，且后台预思考尚未完成："
                f"不要自己现场硬推完整道数学题！直接用 1 句符合你性格的自然过渡话接住（如「{spec['thinking_example']}」），"
                f"然后另起一行立刻输出 `@think: 结合题目与当前画布核查并给出 Level {hint_level} 清晰点拨`。"
            )
        elif hint_level >= 3 or not sparse_canvas:
            lines.append(
                f"- 对方需要核对画布手写步骤或更深层级（Level {hint_level}，画布已有 {stroke_count} 笔）："
                f"先用 1 句符合你性格的自然过渡话接住（如「{spec['thinking_example']}」），"
                f"然后另起一行输出 `@think: 仔细审阅画布手写步骤并完成 Level {hint_level} 核查点拨`。"
            )
    lines.append(
        f"- 画面与节律：{'附当前画布截图（请务必先仔细辨认画布空白处用户的手写笔迹，区分顶部印刷题卡与下方手写内容）' if has_image else '纯文本快速通道'}；"
        f"总笔画 {stroke_count} 笔，停顿 {int(telemetry.get('idle_seconds') or 0)} 秒，"
        f"近期擦改 {int(telemetry.get('recent_erases') or 0) + int(telemetry.get('recent_undos') or 0)} 次。"
    )

    lines.append("")
    lines.append("【诚实边界与思考指令（内部机制，绝不对用户说出）】")
    if has_image:
        lines.append(
            "1. 看图优先：附带截图时，先盯紧画布上用户最新手写的式子、数字或涂鸦，绝不要无视手写内容去照背【后台预思考底稿】！"
            "对于一眼能确认的明显手写错式（如算术错 `1+1=3`、抄错系数、写反符号、移项忘变号、或写了搞笑/跑题式子），"
            "直接按人物性格用 1~2 句自然点破并轻拉回题目，同时另起一行附 `@slip`；复杂多步代数/几何验算则必须附 `@think:` 交给深度核查，绝不瞎猜也绝不剧透最终答案！"
        )
    else:
        lines.append(
            "1. 只能基于【慢脑后台预思考底稿】与【共享黑板】里已核实的信息或明确聊天内容作答；绝不瞎猜手写算式对错，也绝不剧透最终答案！"
        )
    lines.append("2. 什么情况不用 @think（直接秒回完结）：")
    lines.append("   - 画了 `?` 但画布几乎空白 → 先自然问对方怎么了、需不需要方向；")
    lines.append("   - 闲聊/吐槽/打气/道谢 → 按性格随口接一句；")
    lines.append("   - 画布上有清晰一眼可辨的明显算术/符号错式（如 `1+1=3`）→ 立刻按性格点破，尾行附 `@slip`；")
    lines.append(
        "   - 对方主动要解题方向/思路/关键步且已有【后台预思考底稿】（未涉及复杂手写验算）→ 直接用底稿素材按性格秒回，绝不剧透最终数；"
    )
    lines.append("   - 追问的问题【共享黑板】已核实清楚 → 直接基于黑板用自然口吻回答。")
    lines.append("3. 什么情况必须附 `@think: 重点核查什么`：")
    lines.append(
        f"   - 画布上有较长的多步手写推导需要逐行验算/找隐蔽笔误、点了 Level 3/4、或没有预思考底稿且遇到复杂数学推演 → "
        f"先用第一人称自然说一句正在动脑（如「{spec['thinking_example']}」），然后另起一行写 `@think: 重点要核对或推导的内容`。"
    )
    lines.append(
        "4. 自动巡检（auto_*）严格克制且重手写："
        "若画布上有明显手写错误/跑偏（哪怕像 `1+1=3` 这样简单），必须立刻点破并另起一行附 `@slip`，绝不能装没看见或只背题干提示；"
        "若画布写得挺顺、正确无误或几乎还没动笔且无反复擦改，只输出 `@silent` 或 `@nod: 4~10字简短肯定`，绝不主动把【后台预思考底稿】硬推给对方！"
    )

    # MaiBot core secret: place reply_style + subtle random variant RIGHT AT THE END before output!
    lines.append("")
    lines.append("【说话风格（严格照此开口）】")
    lines.append(spec["reply_style"])
    variants = spec.get("style_variants") or ()
    if variants and random.random() < 0.35:
        lines.append(str(random.choice(variants)))
    lines.append(
        "严禁出现「快脑」「慢脑」「推理脑」「外脑」「系统」「AI」「大模型」「首先」「其次」「值得注意的是」「总而言之」等词；"
        "严禁使用 Markdown 加粗、编号列表、引号包裹；严禁输出 JSON；数学符号用行内 $...$。"
    )
    lines.append("")
    lines.append("【输出协议】")
    lines.append("第一行：直接写要对对方说的话（1~2句自然口语，<=56字）。")
    lines.append(
        "可选尾行：发现明显手写错误时另起一行写 `@slip`；需要深度核查/推演时另起一行写 `@think: 重点方向`；"
        "仅在自动巡检静默时只写 `@silent` 或 `@nod: 简短肯定`。"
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
    blackboard: dict[str, Any] | None = None,
    gesture: dict[str, Any] | None = None,
    fast_reply: str = "",
    deep_focus: str = "",
    has_image: bool,
    has_previous_image: bool = False,
    persona_profile: dict[str, Any] | None = None,
    dossier: dict[str, Any] | None = None,
) -> str:
    spec = persona_profile or PERSONA_SPECS["lively"]
    bb = blackboard or {"digest": {}, "transcript": []}
    lines: list[str] = [
        spec["identity"],
        "你是坐在对方右手边的「题有据」数学伴学同伴，对外你就是唯一的一位真人伙伴。",
        "",
        "【五档渐进式表达（由你自主选择最合适的一档 action）】",
        "1. stay_silent：完全静默（不改变界面）。适用于：刚审题/抄条件、正在顺畅书写、或信息太少看不出问题。",
        "2. quiet_nod：安静点头（状态栏轻显 <=10 字正向确认，如「配方法很稳」，绝不弹消息气泡）。适用于：刚漂亮迈过一个关键步。",
        "3. spot_pin：画布空间小锚点（直接在出错步骤或手画 `?` 旁亮起一枚极小圆点）。需给 pin: {x, y, note}（0~1000 归一化，note <=45 字）。",
        "4. soft_whisper：右侧伴学消息气泡。适用于：卡壳停顿、思路跑偏、反复擦改，或学生主动求助。",
        "5. celebrate_wrap：完题收尾（简短真诚夸一句，提醒可存为解析图或做下一题）。适用于：已写出清晰推导并得出正确结论。",
        "",
        "【自主排程与教学克制】",
        "- next_check_in_seconds（12~180）：顺畅推导 60~120 秒；走到易错关口 15~25 秒并带上 stroke_stop；刚给完提示 40~60 秒；已完成 120~180 秒。",
        "- 顺着学生自己的解法流派走，只要可行绝不强塞参考答案的另一套做法。",
        "- 自动巡检（auto_*）时：思路正确只能选 stay_silent 或 quiet_nod；确有笔误、漏条件、卡壳或完题才开口。",
        "- 严格按提示等级控制信息量：",
        "  · Level 1（方向提示）：只点出切入思路或该盯住的条件，绝不写出下一步具体式子或最终答案。",
        "  · Level 2（关键一步）：点出关键辅助线、换元设法或下一步转化方向，保留最终运算给对方完成。",
        "  · Level 3（局部核对）：明确指出手写中哪一步有误或漏了什么条件及原因，不甩整题解答。",
        "  · Level 4（完整思路对照）：清晰梳理完整解题脉络、关键步骤和核对要点。",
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
        dossier_lines = _format_slow_brain_dossier_lines(dossier)
        if dossier_lines:
            lines.extend(dossier_lines)
        else:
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

    lines.append("")
    lines.extend(_format_blackboard_for_prompt(bb, brain="deep", trigger=trigger, hint_level=hint_level))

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
            "- 附带图片：共 2 张。第 1 张是【上次观察时的白板】，第 2 张是【当前最新白板】；请重点对比前后变化，spot_pin 坐标基于第 2 张最新画面（0~1000 归一化）。"
        )
    elif has_image:
        lines.append(
            "- 附带图片：1 张【当前最新白板】；请仔细阅读手写步骤，spot_pin 坐标基于这张画面（0~1000 归一化）。"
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
    if deep_focus:
        lines.append(f"- 本轮优先核查重点：{deep_focus}")
    if fast_reply:
        lines.append(
            f"- 你刚刚已经对学生说了一句过渡话（「{fast_reply[:120]}」）表示正在思考。"
            "界面会把过渡话原位更新成你下面的 suggestion，请给出自然完整的最终回复（别重复“我想好了”之类套话）。"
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
    lines.append("【说话风格（suggestion 必须严格遵守）】")
    lines.append(spec["reply_style"])
    lines.append(
        "永远以第一人称「我」开口，严禁出现「快脑」「慢脑」「推理脑」「外脑」「系统」「AI」「大模型」「首先」「其次」「值得注意的是」「总而言之」；"
        "把核心点拨揉成 1~2 句自然连贯的话（除非 Level 4 完整对照否则绝不写编号分点或 Markdown 加粗）；数学公式用标准 LaTeX（$...$ / $$...$$）。"
    )
    lines.append("")
    lines.append("【输出格式】只输出一个合法 JSON 对象，并务必填写 digest 供下一轮快速衔接：")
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
                "suggestion": "揉成1~2句自然像真人同伴说的话（符合上述风格，绝不出现快脑/推理脑等词；stay_silent/quiet_nod可留空）",
                "pin": {"x": 460, "y": 320, "note": "仅 spot_pin 时填写，不超过45字"},
                "next_check_in_seconds": 45,
                "wake_on": ["erase_burst", "long_pause", "milestone"],
                "digest": {
                    "canvas_summary": "一句话客观概括此刻画布上已写内容",
                    "student_approach": "学生正在走的解法流派",
                    "verified_facts": "你已核实无误的数学判断或发现的具体错误（给下一轮秒回做依据）",
                    "holding_back": "你忍住暂未剧透的暗坑或结论",
                    "next_step_clue": "如果学生马上追问下一步，可以给他的安全线索（不剧透终答）",
                },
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


def _parse_fast_directive_reply(
    raw_text: str,
    *,
    hint_level: int,
    trigger: str,
    gesture: dict[str, Any] | None = None,
    persona_profile: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Parse TalkAct-style speak-first plain text + @think / @silent / @nod directives.

    Falls back seamlessly to `_parse_companion_json` if the model returned JSON.
    """
    text = (raw_text or "").strip()
    spec = persona_profile or PERSONA_SPECS["lively"]
    is_auto = trigger in AUTO_TRIGGERS

    # Backwards-compatible JSON path if a model still emitted structured JSON
    if text.startswith("{") or _JSON_FENCE_RE.search(text):
        parsed = _parse_companion_json(text, hint_level=hint_level, trigger=trigger, brain="fast", gesture=gesture)
        parsed["suggestion"] = _humanize_companion_reply(parsed.get("suggestion") or "", casual=True)
        parsed["thinking_caption"] = _pick_thinking_caption(spec, parsed.get("deep_focus") or "")
        return parsed

    spoken_lines: list[str] = []
    think_focuses: list[str] = []
    saw_silent = False
    saw_slip = False
    nod_text = ""

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if _FAST_SILENT_DIRECTIVE_RE.match(line):
            saw_silent = True
            continue
        nod_match = _FAST_NOD_DIRECTIVE_RE.match(line)
        if nod_match:
            nod_text = _humanize_companion_reply(nod_match.group(1), casual=True)[:12]
            continue
        if _FAST_SLIP_DIRECTIVE_RE.search(line):
            saw_slip = True
            line = _FAST_SLIP_DIRECTIVE_RE.sub("", line).strip()
            if not line:
                continue
        # Inline-robust `@think:` extraction (modeled directly on TalkAct/fast_agent.py)
        parts = _FAST_THINK_DIRECTIVE_RE.split(line)
        head = parts[0].strip()
        for tail in parts[1:]:
            focus = tail.strip()[:80]
            if focus:
                think_focuses.append(focus)
        if head:
            spoken_lines.append(head)

    spoken = _humanize_companion_reply(" ".join(spoken_lines), casual=True)[:600]
    need_deep = bool(think_focuses)
    deep_focus = think_focuses[0] if think_focuses else ""
    next_hint = min(4, hint_level + 1)

    if saw_silent and not spoken and not need_deep and is_auto:
        return {
            "action": "stay_silent",
            "should_speak": False,
            "status": "on_track",
            "urgency": "silent",
            "detected_stage": "推导中",
            "progress_percent": 0,
            "headline": "继续保持节奏",
            "suggestion": "",
            "pin": None,
            "need_deep": False,
            "deep_focus": "",
            "thinking_caption": "",
            "next_check_in_seconds": 60,
            "wake_on": ["erase_burst", "long_pause", "milestone"],
            "memory": {"student_approach": "", "holding_back": "", "mood": ""},
            "digest": {},
            "next_hint_level": next_hint,
        }

    if nod_text and not spoken and not need_deep and is_auto:
        return {
            "action": "quiet_nod",
            "should_speak": False,
            "status": "on_track",
            "urgency": "silent",
            "detected_stage": "推导中",
            "progress_percent": 0,
            "headline": nod_text,
            "suggestion": "",
            "pin": None,
            "need_deep": False,
            "deep_focus": "",
            "thinking_caption": "",
            "next_check_in_seconds": 60,
            "wake_on": ["erase_burst", "long_pause", "milestone"],
            "memory": {"student_approach": "", "holding_back": "", "mood": ""},
            "digest": {},
            "next_hint_level": next_hint,
        }

    if not spoken and need_deep:
        spoken = str(spec.get("thinking_example") or "这题有点复杂，我先仔细想一下")
    elif not spoken:
        spoken = str(spec.get("question_mark_example") or "怎么啦，需要我帮忙吗") if not is_auto else ""

    action = "stay_silent" if (is_auto and not spoken) else "soft_whisper"
    should_speak = bool(spoken) or not is_auto
    if saw_slip and spoken:
        status = "minor_slip"
    elif is_auto and not spoken:
        status = "on_track"
    elif is_auto and spoken:
        status = "stuck"
    else:
        status = "stuck" if (need_deep or trigger in {"gesture_question", "hint_step"}) else "on_track"

    urgency = "silent" if action == "stay_silent" else ("nudge" if saw_slip else "gentle")

    return {
        "action": action,
        "should_speak": should_speak,
        "status": status,
        "urgency": urgency,
        "detected_stage": "思考中" if need_deep else ("核对笔误" if saw_slip else "沟通中"),
        "progress_percent": 0,
        "headline": _make_clean_headline(spoken, max_len=22) if spoken else "伴学提示",
        "suggestion": spoken,
        "pin": None,
        "need_deep": need_deep,
        "deep_focus": deep_focus,
        "thinking_caption": _pick_thinking_caption(spec, deep_focus) if need_deep else "",
        "next_check_in_seconds": 25 if saw_slip else 45,
        "wake_on": ["erase_burst", "long_pause", "milestone"],
        "memory": {"student_approach": "", "holding_back": "", "mood": ""},
        "digest": {},
        "next_hint_level": next_hint,
    }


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
        fallback_text = (
            _humanize_companion_reply(text, casual=(brain == "fast"))[:600]
            if text
            else "暂时没看清你的步骤，可以再多写一两步或直接问我"
        )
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
            "thinking_caption": "",
            "next_check_in_seconds": 60 if is_auto else 45,
            "wake_on": ["erase_burst", "long_pause", "milestone"],
            "memory": {"student_approach": "", "holding_back": "", "mood": ""},
            "digest": {},
            "next_hint_level": min(4, hint_level + 1),
        }

    status = str(parsed.get("status") or "on_track").strip()
    if status not in {"on_track", "minor_slip", "stuck", "completed", "need_more_work"}:
        status = "on_track"
    urgency = str(parsed.get("urgency") or "gentle").strip()
    if urgency not in {"silent", "gentle", "nudge"}:
        urgency = "gentle"
    should_speak = bool(parsed.get("should_speak", True))
    raw_headline = _humanize_companion_reply(str(parsed.get("headline") or ""), casual=True)
    headline = _make_clean_headline(raw_headline, max_len=28) if raw_headline else ""
    suggestion = _humanize_companion_reply(str(parsed.get("suggestion") or ""), casual=(brain == "fast"))[:1600]
    detected_stage = str(parsed.get("detected_stage") or "").strip()[:24] or "推导中"
    pin = _clean_pin(parsed.get("pin"))
    memory = _clean_memory(parsed.get("memory"))
    digest = _clean_digest(parsed.get("digest"), fallback_memory=memory)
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
        "thinking_caption": "",
        "next_check_in_seconds": next_check,
        "wake_on": wake_on,
        "memory": memory,
        "digest": digest,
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


def _prepare_companion_request_config(brain: str) -> tuple[dict[str, Any], int]:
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

    if brain == "fast":
        # Fast Brain aims for ~1-2s conversational speed; forced-thinking models still need enough CoT headroom
        max_tokens = 2048 if request_config.get("thinking") else 768
    else:
        # Deep Brain gets ample CoT headroom so rigorous math verification never truncates
        max_tokens = 8000 if request_config.get("thinking") else 2400
    return request_config, max_tokens


def _invoke_companion_model(prompt: str, image_urls: list[str], *, brain: str = "deep") -> tuple[str, dict[str, Any]]:
    request_config, max_tokens = _prepare_companion_request_config(brain)
    if image_urls and not request_config.get("supports_images"):
        image_urls = []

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
                    time.sleep(delay)
    raise AssertionError("unreachable")


def _invoke_companion_model_stream(
    prompt: str, image_urls: list[str], *, brain: str = "deep"
) -> Iterator[tuple[str, Any]]:
    """Stream tokens from Fast/Deep Brain with provider gate & pre-output 429 retry."""
    request_config, max_tokens = _prepare_companion_request_config(brain)
    if image_urls and not request_config.get("supports_images"):
        image_urls = []

    total_attempts = len(library_ai_settings.RATE_LIMIT_BACKOFF) + 1
    with library_ai_settings._provider_gate(request_config):
        for attempt in range(total_attempts):
            emitted_any = False
            try:
                for ev_kind, ev_val in library_ai_settings._request_stream(
                    request_config, prompt, image_urls, max_tokens, explicit_api=True, standalone=True
                ):
                    emitted_any = True
                    yield (ev_kind, ev_val)
                return
            except library_ai_settings.RateLimitError as error:
                if emitted_any or attempt >= total_attempts - 1:
                    raise
                if library_ai_settings._has_ready_alternate_key(request_config):
                    continue
                delay = (
                    library_ai_settings.RATE_LIMIT_BACKOFF[attempt]
                    if error.retry_after is None
                    else min(15.0, error.retry_after)
                )
                if delay > 0:
                    time.sleep(delay)


class _FastDirectiveStreamFilter:
    """Filter live Fast-Brain tokens so @think/@silent/@nod/@slip & internal prefixes never flicker."""

    def __init__(self) -> None:
        self._buf = ""
        self._head_checked = False
        self._suppressed = False

    def feed(self, chunk: str) -> str:
        if self._suppressed or not chunk:
            return ""
        self._buf += chunk
        if not self._head_checked:
            stripped = self._buf.lstrip()
            if not stripped:
                return ""
            if stripped.startswith(("{", "```", "@")):
                self._suppressed = True
                self._buf = ""
                return ""
            if len(stripped) < 6 and "\n" not in stripped:
                return ""
            cleaned = _INTERNAL_BRAIN_PREFIX_RE.sub("", stripped)
            cleaned = _SCAFFOLD_PREFIX_RE.sub("", cleaned)
            if cleaned.lstrip().startswith(("{", "```", "@")):
                self._suppressed = True
                self._buf = ""
                return ""
            self._buf = cleaned
            self._head_checked = True

        at_idx = self._buf.find("@")
        if at_idx != -1:
            emit = self._buf[:at_idx].rstrip()
            self._buf = ""
            self._suppressed = True
            return emit

        # Hold a trailing newline (+ spaces) briefly in case the next chunk begins with @slip / @think
        nl_idx = self._buf.rfind("\n")
        if nl_idx != -1 and not self._buf[nl_idx + 1 :].strip():
            emit = self._buf[:nl_idx]
            self._buf = self._buf[nl_idx:]
            return emit

        emit = self._buf
        self._buf = ""
        return emit

    def flush(self) -> str:
        if self._suppressed or not self._buf:
            self._buf = ""
            return ""
        rem = self._buf
        self._buf = ""
        if not self._head_checked:
            stripped = rem.lstrip()
            if not stripped or stripped.startswith(("{", "```", "@")):
                return ""
            rem = _INTERNAL_BRAIN_PREFIX_RE.sub("", stripped)
            rem = _SCAFFOLD_PREFIX_RE.sub("", rem)
            if rem.lstrip().startswith(("{", "```", "@")):
                return ""
        at_idx = rem.find("@")
        if at_idx != -1:
            rem = rem[:at_idx]
        return rem.rstrip()


class _JsonSuggestionStreamExtractor:
    """Incrementally extract and unescape the 'suggestion' string field from Deep Brain JSON streams."""

    _KEY_RE = re.compile(r'"suggestion"\s*:\s*"')
    _ESCAPES = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}

    def __init__(self) -> None:
        self._state = "scan"
        self._scan_buf = ""
        self._escaped = False
        self._unicode_buf: list[str] | None = None

    def feed(self, chunk: str) -> str:
        if self._state == "done" or not chunk:
            return ""
        if self._state == "scan":
            self._scan_buf += chunk
            match = self._KEY_RE.search(self._scan_buf)
            if not match:
                if len(self._scan_buf) > 48:
                    self._scan_buf = self._scan_buf[-48:]
                return ""
            rest = self._scan_buf[match.end() :]
            self._scan_buf = ""
            self._state = "in_string"
            chunk = rest

        out: list[str] = []
        for ch in chunk:
            if self._state != "in_string":
                break
            if self._unicode_buf is not None:
                self._unicode_buf.append(ch)
                if len(self._unicode_buf) == 4:
                    hex_str = "".join(self._unicode_buf)
                    self._unicode_buf = None
                    try:
                        out.append(chr(int(hex_str, 16)))
                    except ValueError:
                        pass
                continue
            if self._escaped:
                self._escaped = False
                if ch == "u":
                    self._unicode_buf = []
                else:
                    out.append(self._ESCAPES.get(ch, ch))
                continue
            if ch == "\\":
                self._escaped = True
            elif ch == '"':
                self._state = "done"
                break
            else:
                out.append(ch)
        return "".join(out)


def _format_sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _finalize_companion_turn(
    *,
    board: WhiteboardBoard,
    parsed: dict[str, Any],
    meta: dict[str, Any],
    brain: str,
    trigger: str,
    hint_level: int,
    turn_id: int,
    user_message: str,
    state: dict[str, Any],
    recent_tips: list[dict[str, Any]],
    prior_memory: dict[str, str],
    blackboard: dict[str, Any],
    expected_fp: str,
    api_info: dict[str, Any],
    fast_info: dict[str, Any],
    deep_info: dict[str, Any],
    persona_profile: dict[str, Any],
    used_vision: bool,
    has_previous_image: bool,
) -> dict[str, Any]:
    """Apply restraint policy, Stale Turn Guard, persist SharedBlackboard + tips, and shape public response."""
    result = _apply_restraint_policy(parsed, trigger=trigger, recent_tips=recent_tips)

    # In auto checks, if Fast Brain decided to stay silent or quiet_nod, don't wake Deep Brain
    if brain == "fast" and trigger in AUTO_TRIGGERS and result["action"] in {"stay_silent", "quiet_nod"}:
        result["need_deep"] = False
    # Only suggest deep handoff if Deep Brain is actually ready & configured in dual mode
    if brain == "fast" and not deep_info.get("ready"):
        result["need_deep"] = False
    if brain == "fast" and result.get("need_deep") and not result.get("thinking_caption"):
        result["thinking_caption"] = _pick_thinking_caption(persona_profile, result.get("deep_focus") or "")

    # Post-invocation Stale Turn Guard: re-read DB in case a newer Barge-In turn arrived while Slow Brain ran
    if brain == "deep" and turn_id > 0:
        board.refresh_from_db(fields=["companion_state"])
        fresh_state = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
        fresh_bb = _load_blackboard(fresh_state)
        if int(fresh_bb.get("latest_turn_id") or 0) > turn_id:
            return {
                "ok": True,
                "skipped": True,
                "reason": "stale_turn",
                "brain": brain,
                "result": {
                    "action": "stay_silent",
                    "should_speak": False,
                    "status": "on_track",
                    "urgency": "silent",
                    "detected_stage": "书写中",
                    "progress_percent": 0,
                    "headline": "",
                    "suggestion": "",
                    "pin": None,
                    "need_deep": False,
                    "deep_focus": "",
                    "next_check_in_seconds": 45,
                    "wake_on": ["erase_burst", "long_pause", "milestone"],
                    "next_hint_level": hint_level,
                },
            }
        state = fresh_state
        recent_tips = list(state.get("tips") or [])
        blackboard = fresh_bb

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
        # Merge Slow Brain's rolling State Digest into SharedBlackboard (TalkAct pattern)
        next_digest = _clean_digest(result.get("digest"), fallback_memory=next_memory)
        prev_digest = blackboard.get("digest") or {}
        merged_digest = {
            key: next_digest.get(key) or prev_digest.get(key, "")
            for key in ("canvas_summary", "student_approach", "verified_facts", "holding_back", "next_step_clue")
        }
        if any(merged_digest.values()):
            merged_digest["updated_at"] = now_iso
            blackboard["digest"] = merged_digest

    # Only persist final tips & clean transcript turns (never pollute transcript with stalling lines)
    is_final_turn = brain == "deep" or not result.get("need_deep")
    if is_final_turn:
        transcript = list(blackboard.get("transcript") or [])
        if user_message:
            if not transcript or transcript[-1].get("role") != "user" or transcript[-1].get("text") != user_message:
                transcript.append({"role": "user", "text": user_message[:300], "at": now_iso})
        if result["should_speak"] and (result["suggestion"] or result.get("pin")):
            spoken_final = str(result["suggestion"] or (result.get("pin") or {}).get("note") or "").strip()
            if spoken_final:
                transcript.append({"role": "assistant", "text": spoken_final[:300], "at": now_iso})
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
        blackboard["transcript"] = transcript[-MAX_BLACKBOARD_TRANSCRIPT:]

    # Preserve any background silent pre-think that finished concurrently while this turn ran
    if not _has_valid_prethink(blackboard.get("prethink"), expected_fp):
        board.refresh_from_db(fields=["companion_state"])
        latest_state = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
        latest_bb = _load_blackboard(latest_state)
        if _has_valid_prethink(latest_bb.get("prethink"), expected_fp):
            blackboard["prethink"] = latest_bb["prethink"]

    state["blackboard"] = blackboard
    board.companion_state = state
    board.save(update_fields=["companion_state", "updated_at"])

    public_result = {k: v for k, v in result.items() if k not in {"memory", "digest"}}
    fallback_model = str(fast_info.get("model") or api_info["model"]) if brain == "fast" else str(api_info["model"])
    return {
        "ok": True,
        "skipped": False,
        "brain": brain,
        "brain_label": "快脑" if brain == "fast" else "推理脑",
        "used_vision": used_vision,
        "used_diff": has_previous_image,
        "used_prethink": _has_valid_prethink(blackboard.get("prethink"), expected_fp),
        "model": str(meta.get("model") or fallback_model),
        "result": public_result,
    }


def _fast_truncation_fallback(
    *, trigger: str, hint_level: int, persona_profile: dict[str, Any], fast_info: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any]]:
    meta = {"model": str(fast_info.get("model") or "")}
    fallback_focus = f"完成 Level {hint_level} 核查与数学点拨"
    parsed = {
        "action": "soft_whisper",
        "should_speak": True,
        "status": "stuck" if trigger in {"hint_step", "gesture_question"} else "on_track",
        "urgency": "gentle",
        "detected_stage": "思考中",
        "progress_percent": 0,
        "headline": "让我仔细看看",
        "suggestion": persona_profile["thinking_example"],
        "pin": None,
        "need_deep": True,
        "deep_focus": fallback_focus,
        "thinking_caption": _pick_thinking_caption(persona_profile, fallback_focus),
        "next_check_in_seconds": 45,
        "wake_on": ["erase_burst", "long_pause", "milestone"],
        "memory": {},
        "digest": {},
        "next_hint_level": min(4, hint_level + 1),
    }
    return parsed, meta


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
        wants_stream = payload.get("stream") is True
        user_message = str(payload.get("user_message") or "").strip()[:MAX_USER_MESSAGE_CHARS]
        fast_reply = str(payload.get("fast_reply") or "").strip()[:240]
        deep_focus = str(payload.get("deep_focus") or "").strip()[:120]
        try:
            turn_id = max(0, int(payload.get("turn_id") or 0))
        except (TypeError, ValueError):
            turn_id = 0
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
        blackboard = _load_blackboard(state)
        question = _question_payload_for_whiteboard(board.publication)
        dossier = _extract_slow_brain_dossier(board.publication) if board.publication else None
        expected_fp = _question_fingerprint(question, dossier=dossier)
        if question and not _has_valid_prethink(blackboard.get("prethink"), expected_fp):
            cached_pt = _find_cached_prethink(board, expected_fp)
            if cached_pt:
                blackboard["prethink"] = cached_pt
        prefs = load_companion_settings()
        persona_profile = _resolve_persona_profile(prefs)

        # Responder-Thinker Stale Turn Guard (pre-check): drop superseded deep requests immediately
        latest_turn = int(blackboard.get("latest_turn_id") or 0)
        if brain == "deep" and turn_id > 0 and turn_id < latest_turn:
            return JsonResponse(
                {
                    "ok": True,
                    "skipped": True,
                    "reason": "stale_turn",
                    "brain": brain,
                    "result": {
                        "action": "stay_silent",
                        "should_speak": False,
                        "status": "on_track",
                        "urgency": "silent",
                        "detected_stage": "书写中",
                        "progress_percent": 0,
                        "headline": "",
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
        if turn_id > latest_turn:
            blackboard["latest_turn_id"] = turn_id
            state["blackboard"] = blackboard
            board.companion_state = state
            board.save(update_fields=["companion_state", "updated_at"])

        if brain == "fast":
            prompt = _build_fast_companion_prompt(
                question=question,
                trigger=trigger,
                hint_level=hint_level,
                user_message=user_message,
                telemetry=telemetry,
                gesture=gesture,
                has_image=bool(image_urls),
                persona_profile=persona_profile,
                blackboard=blackboard,
            )
        else:
            prompt = _build_companion_prompt(
                question=question,
                trigger=trigger,
                hint_level=hint_level,
                user_message=user_message,
                telemetry=telemetry,
                recent_tips=recent_tips,
                working_memory=prior_memory,
                blackboard=blackboard,
                gesture=gesture,
                fast_reply=fast_reply,
                deep_focus=deep_focus,
                has_image=bool(image_urls),
                has_previous_image=has_previous_image,
                persona_profile=persona_profile,
                dossier=dossier,
            )

        if wants_stream:
            # Stream live visible deltas for interactive turns & Stage-2 deep handoffs;
            # keep auto_* patrols flicker-free until final restraint/collapse decision.
            allow_live_delta = trigger not in AUTO_TRIGGERS or bool(fast_reply)

            def _sse_stream() -> Iterator[str]:
                yield _format_sse("start", {"brain": brain})
                raw_reply = ""
                meta: dict[str, Any] = {}
                parsed: dict[str, Any] | None = None
                fast_filter = _FastDirectiveStreamFilter() if brain == "fast" else None
                deep_extractor = _JsonSuggestionStreamExtractor() if brain == "deep" else None
                last_think_emit = 0.0
                emitted_delta = False

                try:
                    for ev_kind, ev_val in _invoke_companion_model_stream(prompt, image_urls, brain=brain):
                        if ev_kind == "reasoning":
                            now_ts = time.monotonic()
                            if allow_live_delta and now_ts - last_think_emit >= 1.2:
                                last_think_emit = now_ts
                                caption = _pick_thinking_caption(persona_profile, deep_focus)
                                yield _format_sse("thinking", {"caption": caption})
                        elif ev_kind == "content":
                            piece = str(ev_val or "")
                            if not piece or not allow_live_delta:
                                continue
                            if fast_filter is not None:
                                out_chunk = fast_filter.feed(piece)
                            elif deep_extractor is not None:
                                out_chunk = deep_extractor.feed(piece)
                            else:
                                out_chunk = ""
                            if out_chunk:
                                emitted_delta = True
                                yield _format_sse("delta", {"text": out_chunk})
                        elif ev_kind == "done":
                            done_obj = ev_val if isinstance(ev_val, dict) else {}
                            raw_reply = str(done_obj.get("text") or "")
                            meta = {
                                "model": str(done_obj.get("model") or ""),
                                "thinking": bool(done_obj.get("thinking")),
                            }

                    if allow_live_delta and fast_filter is not None:
                        tail = fast_filter.flush()
                        if tail:
                            emitted_delta = True
                            yield _format_sse("delta", {"text": tail})

                    if brain == "fast":
                        parsed = _parse_fast_directive_reply(
                            raw_reply,
                            hint_level=hint_level,
                            trigger=trigger,
                            gesture=gesture,
                            persona_profile=persona_profile,
                        )
                    else:
                        parsed = _parse_companion_json(
                            raw_reply, hint_level=hint_level, trigger=trigger, brain=brain, gesture=gesture
                        )
                except library_ai_settings.TruncationError:
                    if brain == "fast" and prefs["dual_mode"] == "dual" and deep_info.get("ready"):
                        parsed, meta = _fast_truncation_fallback(
                            trigger=trigger, hint_level=hint_level, persona_profile=persona_profile, fast_info=fast_info
                        )
                        if allow_live_delta and not emitted_delta and parsed["suggestion"]:
                            yield _format_sse("delta", {"text": parsed["suggestion"]})
                    else:
                        yield _format_sse("error", {"ok": False, "error": "回复超过长度限制，请稍后重试。"})
                        return
                except library_ai_settings.ServiceError as exc:
                    yield _format_sse("error", {"ok": False, "error": str(exc)})
                    return
                except Exception as exc:  # noqa: BLE001 - 流式异常转 SSE error 避免前端挂起
                    logger.warning("whiteboard companion stream failed: %s", exc)
                    yield _format_sse("error", {"ok": False, "error": f"伴学分析暂时未完成：{exc}"})
                    return

                final_payload = _finalize_companion_turn(
                    board=board,
                    parsed=parsed,
                    meta=meta,
                    brain=brain,
                    trigger=trigger,
                    hint_level=hint_level,
                    turn_id=turn_id,
                    user_message=user_message,
                    state=state,
                    recent_tips=recent_tips,
                    prior_memory=prior_memory,
                    blackboard=blackboard,
                    expected_fp=expected_fp,
                    api_info=api_info,
                    fast_info=fast_info,
                    deep_info=deep_info,
                    persona_profile=persona_profile,
                    used_vision=bool(image_urls),
                    has_previous_image=has_previous_image,
                )
                yield _format_sse("done", final_payload)

            # Prevent GZipMiddleware from compressing/buffering SSE event streams while keeping stock GZipMiddleware intact
            request.META["HTTP_ACCEPT_ENCODING"] = ""
            stream_resp = StreamingHttpResponse(_sse_stream(), content_type="text/event-stream; charset=utf-8")
            stream_resp["Cache-Control"] = "no-cache, no-transform"
            stream_resp["X-Accel-Buffering"] = "no"
            return stream_resp

        if brain == "fast":
            try:
                raw_reply, meta = _invoke_companion_model(prompt, image_urls, brain="fast")
                parsed = _parse_fast_directive_reply(
                    raw_reply, hint_level=hint_level, trigger=trigger, gesture=gesture, persona_profile=persona_profile
                )
            except library_ai_settings.TruncationError:
                if prefs["dual_mode"] == "dual" and deep_info.get("ready"):
                    parsed, meta = _fast_truncation_fallback(
                        trigger=trigger, hint_level=hint_level, persona_profile=persona_profile, fast_info=fast_info
                    )
                else:
                    raise
        else:
            raw_reply, meta = _invoke_companion_model(prompt, image_urls)
            parsed = _parse_companion_json(
                raw_reply, hint_level=hint_level, trigger=trigger, brain=brain, gesture=gesture
            )

        final_payload = _finalize_companion_turn(
            board=board,
            parsed=parsed,
            meta=meta,
            brain=brain,
            trigger=trigger,
            hint_level=hint_level,
            turn_id=turn_id,
            user_message=user_message,
            state=state,
            recent_tips=recent_tips,
            prior_memory=prior_memory,
            blackboard=blackboard,
            expected_fp=expected_fp,
            api_info=api_info,
            fast_info=fast_info,
            deep_info=deep_info,
            persona_profile=persona_profile,
            used_vision=bool(image_urls),
            has_previous_image=has_previous_image,
        )
        return JsonResponse(final_payload)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except library_ai_settings.ServiceError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=503)
    except Exception as exc:  # noqa: BLE001 - 外部接口异常不应导致前端白屏
        logger.warning("whiteboard companion check failed: %s", exc)
        return JsonResponse({"ok": False, "error": f"伴学分析暂时未完成：{exc}"}, status=502)


@csrf_exempt
def companion_prethink_view(request: HttpRequest, board_id: uuid.UUID) -> HttpResponse:
    """Silent backstage Slow-Brain pre-think on question open (stores dossier, never speaks)."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        board = get_object_or_404(WhiteboardBoard.objects.select_related("publication"), pk=board_id)
        if board.publication is None:
            return JsonResponse({"ok": True, "skipped": True, "reason": "no_question", "silent": True})

        prefs = load_companion_settings()
        if prefs["dual_mode"] == "fast_only":
            return JsonResponse({"ok": True, "skipped": True, "reason": "fast_only", "silent": True})

        api_info = companion_status_payload()
        if not api_info.get("api_ready"):
            return JsonResponse({"ok": True, "skipped": True, "reason": "deep_unavailable", "silent": True})

        question = _question_payload_for_whiteboard(board.publication)
        if not question:
            return JsonResponse({"ok": True, "skipped": True, "reason": "no_question", "silent": True})
        dossier = _extract_slow_brain_dossier(board.publication)
        expected_fp = _question_fingerprint(question, dossier=dossier)

        # Reuse cached pre-think on this board or any sibling board of the same question (0 API calls)
        cached = _find_cached_prethink(board, expected_fp)
        if cached:
            state = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
            bb = _load_blackboard(state)
            if not _has_valid_prethink(bb.get("prethink"), expected_fp):
                bb["prethink"] = cached
                state["blackboard"] = bb
                board.companion_state = state
                board.save(update_fields=["companion_state", "updated_at"])
            return JsonResponse({"ok": True, "ready": True, "cached": True, "silent": True})

        inflight_key = f"pub:{board.publication_id}" if board.publication_id else f"board:{board.pk}"
        with _PRETHINK_LOCK:
            if inflight_key in _PRETHINK_INFLIGHT:
                return JsonResponse({"ok": True, "ready": False, "in_progress": True, "silent": True})
            _PRETHINK_INFLIGHT.add(inflight_key)

        try:
            deep_info = api_info.get("deep_brain") or {}
            pre_images = (
                _collect_prethink_images(board.publication) if bool(deep_info.get("supports_images", True)) else []
            )
            prompt = _build_prethink_prompt(question=question, has_image=bool(pre_images), dossier=dossier)
            raw_reply, meta = _invoke_companion_model(prompt, pre_images, brain="deep")
            prethink = _parse_prethink_json(raw_reply, question_fingerprint=expected_fp)
            if not _has_valid_prethink(prethink, expected_fp):
                return JsonResponse({"ok": True, "ready": False, "skipped": True, "reason": "empty", "silent": True})

            # Atomic merge after Slow Brain finishes: never overwrite newer tips, transcript, digest, or turn_id!
            board.refresh_from_db(fields=["companion_state"])
            fresh_state = dict(board.companion_state) if isinstance(board.companion_state, dict) else {}
            fresh_bb = _load_blackboard(fresh_state)
            fresh_bb["prethink"] = prethink

            # Gently seed empty digest fields without overwriting any live canvas observation
            cur_digest = dict(fresh_bb.get("digest") or {})
            if not cur_digest.get("verified_facts") and prethink.get("problem_structure"):
                cur_digest["verified_facts"] = prethink["problem_structure"][:200]
            if not cur_digest.get("holding_back") and prethink.get("common_traps"):
                cur_digest["holding_back"] = prethink["common_traps"][:120]
            if not cur_digest.get("next_step_clue") and prethink.get("hint_lv1"):
                cur_digest["next_step_clue"] = prethink["hint_lv1"][:140]
            if any(cur_digest.get(k) for k in ("verified_facts", "holding_back", "next_step_clue")):
                if not cur_digest.get("updated_at"):
                    cur_digest["updated_at"] = prethink["updated_at"]
                fresh_bb["digest"] = cur_digest

            fresh_state["blackboard"] = fresh_bb
            board.companion_state = fresh_state
            board.save(update_fields=["companion_state", "updated_at"])
            return JsonResponse(
                {
                    "ok": True,
                    "ready": True,
                    "cached": False,
                    "silent": True,
                    "model": str(meta.get("model") or api_info.get("model") or ""),
                }
            )
        finally:
            with _PRETHINK_LOCK:
                _PRETHINK_INFLIGHT.discard(inflight_key)
    except WhiteboardError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=exc.status)
    except library_ai_settings.ServiceError as exc:
        return JsonResponse({"ok": True, "ready": False, "skipped": True, "reason": str(exc), "silent": True})
    except Exception as exc:  # noqa: BLE001 - 后台静默预思考失败绝不影响用户做题
        logger.debug("whiteboard silent prethink skipped: %s", exc)
        return JsonResponse({"ok": True, "ready": False, "skipped": True, "reason": "prethink_failed", "silent": True})
